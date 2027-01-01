import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_COMPOSITE_FIELDS_VERSION,
  compareDesignTokenCompositeFields,
  type DesignTokenCompositeFieldsInput,
} from '../src/design-token-composite-fields.js';

const fixture = (): DesignTokenCompositeFieldsInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'theme.json',
        complete: true,
        tokens: [
          {
            key: 'type',
            type: 'typography',
            fields: [
              { name: 'fontFamily', type: 'string' },
              { name: 'lineHeight', type: 'number' },
            ],
          },
          {
            key: 'shadow',
            type: 'shadow',
            fields: [
              { name: 'color', type: 'color' },
              { name: 'blur', type: 'string' },
            ],
          },
          { key: 'alias', alias: 'type' },
          { key: 'cycleA', alias: 'cycleB' },
          { key: 'cycleB', alias: 'cycleA' },
        ],
      },
    ],
  },
  after: {
    themes: [
      {
        name: 'light',
        file: 'theme-v2.json',
        complete: true,
        tokens: [
          {
            key: 'type',
            type: 'typography',
            fields: [
              { name: 'fontFamily', type: 'string' },
              { name: 'color', type: 'number' },
              { name: 'weight', type: 'number' },
            ],
          },
          {
            key: 'shadow',
            type: 'shadow',
            fields: [
              { name: 'color', type: 'string' },
              { name: 'blur', type: 'number' },
            ],
          },
          { key: 'alias', alias: 'type' },
          { key: 'cycleA', alias: 'cycleB' },
          { key: 'cycleB', alias: 'cycleA' },
        ],
      },
    ],
  },
  usages: [
    {
      theme: 'light',
      file: 'src/text.css',
      line: 3,
      key: 'type',
      expectedType: 'typography',
      requirements: [
        { component: 'lineHeight', expectedType: 'number' },
        { component: 'fontFamily', expectedType: 'string' },
      ],
    },
    {
      theme: 'light',
      file: 'src/card.css',
      line: 8,
      key: 'shadow',
      expectedType: 'shadow',
      requirements: [
        { component: 'color', expectedType: 'color' },
        { component: 'blur', expectedType: 'number' },
      ],
    },
  ],
});

describe('design token composite fields', () => {
  it('reports newly removed and mistyped required fields with token use identity', () => {
    const result = compareDesignTokenCompositeFields(fixture());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_COMPOSITE_FIELDS_VERSION);
    expect(result.unresolved).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'required-component-type-mismatch',
        theme: 'light',
        themeFile: 'theme-v2.json',
        file: 'src/card.css',
        line: 8,
        key: 'shadow',
        beforeTerminalKey: 'shadow',
        afterTerminalKey: 'shadow',
        expectedType: 'color',
        component: 'color',
        beforeComponentType: 'color',
        afterComponentType: 'string',
      },
      {
        code: 'required-component-removed',
        theme: 'light',
        themeFile: 'theme-v2.json',
        file: 'src/text.css',
        line: 3,
        key: 'type',
        beforeTerminalKey: 'type',
        afterTerminalKey: 'type',
        expectedType: 'number',
        component: 'lineHeight',
        beforeComponentType: 'number',
      },
    ]);
  });

  it('follows aliases and ignores optional additions, corrected fields, unrelated themes and changed outer types', () => {
    const base = fixture();
    const input: DesignTokenCompositeFieldsInput = {
      ...base,
      usages: [
        {
          theme: 'light',
          file: 'src/a.css',
          line: 1,
          key: 'alias',
          expectedType: 'typography',
          requirements: [{ component: 'fontFamily', expectedType: 'string' }],
        },
        {
          theme: 'light',
          file: 'src/a.css',
          line: 2,
          key: 'shadow',
          expectedType: 'shadow',
          requirements: [{ component: 'blur', expectedType: 'number' }],
        },
      ],
      after: {
        themes: [
          {
            name: 'light',
            file: 'theme-v2.json',
            complete: true,
            tokens: [
              { key: 'alias', alias: 'type' },
              {
                key: 'type',
                type: 'typography',
                fields: [
                  { name: 'fontFamily', type: 'string' },
                  { name: 'optional', type: 'boolean' },
                ],
              },
              { key: 'shadow', type: 'shadow', fields: [{ name: 'blur', type: 'number' }] },
            ],
          },
          { name: 'dark', file: 'dark.json', complete: true, tokens: [] },
        ],
      },
    };
    const result = compareDesignTokenCompositeFields(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('distinguishes incomplete and unresolved aliases from clean results', () => {
    const input: DesignTokenCompositeFieldsInput = {
      ...fixture(),
      usages: [
        ...fixture().usages,
        {
          theme: 'light',
          file: 'src/cycle.css',
          line: 4,
          key: 'cycleA',
          expectedType: 'typography',
          requirements: [{ component: 'fontFamily', expectedType: 'string' }],
        },
      ],
      after: {
        themes: [
          {
            name: 'light',
            file: 'partial.json',
            complete: false,
            tokens: [
              { key: 'type', alias: 'missing' },
              { key: 'shadow', type: 'shadow', fields: [] },
              { key: 'cycleA', alias: 'cycleB' },
              { key: 'cycleB', alias: 'cycleA' },
            ],
          },
        ],
      },
    };
    const result = compareDesignTokenCompositeFields(input);
    expect(result.diagnostics).toEqual([]);
    expect(result.unresolved).toEqual(
      expect.arrayContaining([
        {
          code: 'incomplete-theme',
          side: 'after',
          theme: 'light',
          themeFile: 'partial.json',
          file: 'src/card.css',
          line: 8,
          key: 'shadow',
          reference: 'shadow',
        },
        {
          code: 'missing-reference',
          side: 'after',
          theme: 'light',
          themeFile: 'partial.json',
          file: 'src/text.css',
          line: 3,
          key: 'type',
          reference: 'missing',
        },
        {
          code: 'alias-cycle',
          side: 'before',
          theme: 'light',
          themeFile: 'theme.json',
          file: 'src/cycle.css',
          line: 4,
          key: 'cycleA',
          reference: 'cycleA',
        },
        {
          code: 'alias-cycle',
          side: 'after',
          theme: 'light',
          themeFile: 'partial.json',
          file: 'src/cycle.css',
          line: 4,
          key: 'cycleA',
          reference: 'cycleA',
        },
      ]),
    );
    expect(result.unresolved).toHaveLength(4);
  });

  it('deduplicates exact usages, sorts deterministically and rejects duplicate keys and conflicts', () => {
    const base = fixture();
    const input: DesignTokenCompositeFieldsInput = {
      ...base,
      usages: [base.usages[0]!, base.usages[0]!],
    };
    expect(compareDesignTokenCompositeFields(input).diagnostics).toHaveLength(1);
    expect(() =>
      compareDesignTokenCompositeFields({
        ...fixture(),
        before: {
          themes: [
            {
              ...fixture().before.themes[0]!,
              tokens: [
                { key: 'x', type: 'shadow', fields: [] },
                { key: 'x', type: 'shadow', fields: [] },
              ],
            },
          ],
        },
      }),
    ).toThrow('duplicate token');
    const conflictingBase = fixture();
    const conflicting: DesignTokenCompositeFieldsInput = {
      ...conflictingBase,
      usages: [
        conflictingBase.usages[0]!,
        {
          ...conflictingBase.usages[0]!,
          requirements: [{ component: 'lineHeight', expectedType: 'string' }],
        },
      ],
    };
    expect(() => compareDesignTokenCompositeFields(conflicting)).toThrow('conflicting usage');
  });
});
