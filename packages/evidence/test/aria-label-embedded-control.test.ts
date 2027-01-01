import { describe, expect, it } from 'vitest';
import {
  compareAriaLabelEmbeddedControl,
  type AriaLabelEmbeddedSnapshot,
} from '../src/aria-label-embedded-control.js';

const location = { path: 'src/form.tsx', line: 12 };
const provenance = { status: 'executed' as const, tool: 'axe-core', toolVersion: '4.10.3' };
const mappings = {
  version: '2027.1',
  rules: [
    {
      tool: 'axe-core',
      toolVersion: '4.10.3',
      rule: 'aria/embedded-control-value-loss',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const owner = {
  location,
  documentId: 'page',
  treeScope: 'root',
  sourceId: 'field-name',
  ariaLabelledby: 'label',
};
const snapshot = (
  value: string | null,
  overrides: Partial<AriaLabelEmbeddedSnapshot> = {},
  controlKind: 'textbox' | 'selected-option' = 'textbox',
): AriaLabelEmbeddedSnapshot => ({
  relationships: {
    documents: [
      {
        id: 'page',
        complete: true,
        dynamicContent: false,
        nodes: [
          { location, treeScope: 'root', ariaLabelledby: 'label' },
          { location: { path: 'src/form.tsx', line: 4 }, treeScope: 'root', id: 'label' },
        ],
      },
    ],
  },
  owners: [owner],
  labels: [
    {
      documentId: 'page',
      treeScope: 'root',
      id: 'label',
      location: { path: 'src/form.tsx', line: 4 },
      contributions: [
        { kind: 'text', text: 'Quantity ' },
        { kind: controlKind, controlId: 'qty', valueSource: 'static', value },
        { kind: 'text', text: ' units' },
      ],
    },
  ],
  ...overrides,
});
const run = (
  before: AriaLabelEmbeddedSnapshot,
  after: AriaLabelEmbeddedSnapshot,
  changedLines = [{ path: 'src/form.tsx', lines: [{ start: 12, end: 12 }] }],
) => compareAriaLabelEmbeddedControl({ before, after, changedLines, provenance, mappings });

describe('ARIA labelledby embedded control value loss', () => {
  it('reports a lost value when surrounding literal text is unchanged', () => {
    const result = run(snapshot('3'), snapshot(''));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      status: 'embedded_value_lost',
      referenceIds: ['label'],
      changeMatch: 'changed_line',
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
      mapping: 'mapped',
    });
  });

  it('treats numeric zero rendered as text as a nonempty contribution', () => {
    expect(run(snapshot('0'), snapshot('0')).findings).toEqual([]);
    expect(run(snapshot('0'), snapshot('')).findings).toHaveLength(1);
  });

  it('does not report a replacement value', () => {
    expect(run(snapshot('3'), snapshot('4')).findings).toEqual([]);
  });

  it('supports selected option values with literal text on both sides', () => {
    expect(
      run(snapshot('Large', {}, 'selected-option'), snapshot('', {}, 'selected-option')).findings,
    ).toMatchObject([{ controlKind: 'selected-option', controlId: 'qty' }]);
  });

  it('isolates repeated IDs in separate documents', () => {
    const before = snapshot('3', {
      relationships: {
        documents: [
          {
            id: 'page',
            complete: true,
            dynamicContent: false,
            nodes: [
              { location, treeScope: 'root', ariaLabelledby: 'label' },
              { location: { path: 'src/form.tsx', line: 4 }, treeScope: 'root', id: 'label' },
            ],
          },
          {
            id: 'other',
            complete: true,
            dynamicContent: false,
            nodes: [
              { location: { path: 'src/other.tsx', line: 4 }, treeScope: 'root', id: 'label' },
            ],
          },
        ],
      },
    });
    expect(run(before, snapshot('')).findings).toHaveLength(1);
  });

  it('keeps dynamic observations inconclusive', () => {
    const after = snapshot('', {
      relationships: {
        documents: [
          {
            id: 'page',
            complete: true,
            dynamicContent: true,
            nodes: [
              { location, treeScope: 'root', ariaLabelledby: 'label' },
              { location: { path: 'src/form.tsx', line: 4 }, treeScope: 'root', id: 'label' },
            ],
          },
        ],
      },
    });
    expect(run(snapshot('3'), after).findings).toEqual([]);
    expect(run(snapshot('3'), after).uncertainties[0]?.reason).toBe('dynamic_observation');
  });

  it('omits findings outside changed lines', () => {
    expect(
      run(snapshot('3'), snapshot(''), [{ path: 'src/form.tsx', lines: [{ start: 20, end: 21 }] }])
        .findings,
    ).toEqual([]);
  });
});
