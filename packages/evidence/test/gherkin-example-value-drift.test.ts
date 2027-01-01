import { describe, expect, it } from 'vitest';
import {
  detectGherkinExampleValueDrift,
  type GherkinValueDriftOutline,
} from '../src/gherkin-example-value-drift.js';

const ref = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const outline = (patch: Partial<GherkinValueDriftOutline> = {}): GherkinValueDriftOutline => ({
  path: 'features/orders.feature',
  line: 4,
  name: 'order <sku>',
  references: [ref],
  steps: [{ line: 5, text: 'Given <sku> costs <price>', placeholders: ['sku', 'price'] }],
  examples: [
    {
      line: 9,
      identity: 'orders',
      name: 'orders',
      headers: ['sku', 'price', 'note'],
      rows: [{ line: 11, identity: 'row-a', cells: ['A', '10', 'old note'] }],
    },
  ],
  ...patch,
});

describe('gherkin example value drift', () => {
  it('reports only consumed values, aligns reordered headers, and omits raw cell text', () => {
    const base = outline();
    const head = outline({
      examples: [
        {
          ...base.examples[0]!,
          headers: ['note', 'price', 'sku'],
          rows: [{ line: 21, identity: 'row-a', cells: ['changed unused', '12', 'A'] }],
        },
      ],
    });
    const result = detectGherkinExampleValueDrift({ base: [base], head: [head] });
    expect(result.status).toBe('findings');
    expect(result.findings).toEqual([
      expect.objectContaining({
        path: 'features/orders.feature',
        rowIdentity: 'row-a',
        requirement: ref,
        placeholders: ['price'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('changed unused');
    expect(JSON.stringify(result)).not.toContain('12');
  });

  it('does not report changed unused data or deleted rows', () => {
    const base = outline();
    const unused = outline({
      examples: [
        {
          ...base.examples[0]!,
          rows: [{ line: 21, identity: 'row-a', cells: ['A', '10', 'new note'] }],
        },
      ],
    });
    expect(detectGherkinExampleValueDrift({ base: [base], head: [unused] }).findings).toEqual([]);
    expect(
      detectGherkinExampleValueDrift({ base: [base], head: [outline({ examples: [] })] }),
    ).toMatchObject({ status: 'clean', findings: [] });
  });

  it('keeps repeated row identities in distinct examples blocks separate', () => {
    const base = outline({
      examples: [
        {
          line: 9,
          identity: 'first',
          name: 'repeated',
          headers: ['sku', 'price'],
          rows: [{ line: 11, identity: 'same', cells: ['A', '10'] }],
        },
        {
          line: 19,
          identity: 'second',
          name: 'repeated',
          headers: ['sku', 'price'],
          rows: [{ line: 21, identity: 'same', cells: ['B', '20'] }],
        },
      ],
    });
    const head = outline({
      examples: [
        { ...base.examples[0]!, rows: [{ line: 31, identity: 'same', cells: ['A', '11'] }] },
        { ...base.examples[1]!, rows: [{ line: 41, identity: 'same', cells: ['B', '20'] }] },
      ],
    });
    const result = detectGherkinExampleValueDrift({ base: [base], head: [head] });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ examplesLine: 9, placeholders: ['price'] });
  });

  it('marks missing bindings and duplicate row identity as incomplete', () => {
    const base = outline();
    const missing = outline({
      examples: [
        {
          ...base.examples[0]!,
          headers: ['sku'],
          rows: [{ line: 21, identity: 'row-a', cells: ['A'] }],
        },
      ],
    });
    expect(detectGherkinExampleValueDrift({ base: [base], head: [missing] })).toMatchObject({
      status: 'incomplete',
      incomplete: [expect.objectContaining({ reason: 'missing_binding' })],
    });
    const ambiguous = outline({
      examples: [
        {
          ...base.examples[0]!,
          rows: [
            base.examples[0]!.rows[0]!,
            { line: 12, identity: 'row-a', cells: ['B', '20', 'x'] },
          ],
        },
      ],
    });
    expect(detectGherkinExampleValueDrift({ base: [ambiguous], head: [base] })).toMatchObject({
      status: 'incomplete',
      incomplete: [expect.objectContaining({ reason: 'ambiguous_identity' })],
    });
  });
});
