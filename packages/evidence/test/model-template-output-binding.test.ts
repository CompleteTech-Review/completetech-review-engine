import { describe, expect, it } from 'vitest';
import { compareModelTemplateOutputBindings as compare } from '../src/model-template-output-binding.js';

const schema = (required: string[], properties: Record<string, unknown>) => ({
  type: 'object',
  required,
  properties,
});
const binding = (input: string, path: string[], hasFallback = false) => ({
  templateId: 'review-template',
  input,
  path,
  hasFallback,
});
const snapshot = (
  schemaValue: unknown,
  bindings = [binding('customerName', ['customer', 'name'])],
) => ({ schema: schemaValue, bindings });
const complete = { status: 'complete', evidenceLevel: 'model_inferred' };

describe('compareModelTemplateOutputBindings', () => {
  it('reports a newly optional nested parent and preserves template and first affected segment', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema([], { customer: schema(['name'], { name: { type: 'string' } }) });
    expect(compare(snapshot(before), snapshot(after))).toEqual({
      validatorVersion: '1.0.0',
      ...complete,
      diagnostics: [
        {
          code: 'binding-became-optional',
          templateId: 'review-template',
          input: 'customerName',
          firstAffectedSegment: 'customer',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports each binding sharing an optional prefix once', () => {
    const before = schema(['customer'], {
      customer: schema(['name', 'email'], { name: { type: 'string' }, email: { type: 'string' } }),
    });
    const after = schema([], {
      customer: schema(['name', 'email'], { name: { type: 'string' }, email: { type: 'string' } }),
    });
    const bindings = [
      binding('name', ['customer', 'name']),
      binding('email', ['customer', 'email']),
    ];
    const result = compare(snapshot(before, bindings), snapshot(after, bindings));
    expect(result.diagnostics).toMatchObject([
      { templateId: 'review-template', input: 'email', firstAffectedSegment: 'customer' },
      { templateId: 'review-template', input: 'name', firstAffectedSegment: 'customer' },
    ]);
  });

  it('ignores optionality that did not change and bindings with a declared fallback', () => {
    const optional = schema([], { customer: schema(['name'], { name: { type: 'string' } }) });
    const items = [
      binding('raw', ['customer', 'name']),
      binding('defaulted', ['customer', 'name'], true),
    ];
    expect(compare(snapshot(optional, items), snapshot(optional, items))).toMatchObject({
      ...complete,
      diagnostics: [],
    });
  });

  it('reports a newly optional path when its fallback is removed', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema([], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    expect(
      compare(
        snapshot(before, [binding('customerName', ['customer', 'name'], true)]),
        snapshot(after, [binding('customerName', ['customer', 'name'])]),
      ).diagnostics,
    ).toMatchObject([{ code: 'binding-became-optional', firstAffectedSegment: 'customer' }]);
  });

  it('returns inconclusive when a bound property is missing', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema(['customer'], { customer: schema([], {}) });
    expect(compare(snapshot(before), snapshot(after))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('keeps property names containing dots as single path segments', () => {
    const before = schema(['account.info'], {
      'account.info': schema(['display.name'], { 'display.name': { type: 'string' } }),
    });
    const after = schema([], {
      'account.info': schema(['display.name'], { 'display.name': { type: 'string' } }),
    });
    expect(
      compare(
        snapshot(before, [binding('display', ['account.info', 'display.name'])]),
        snapshot(after, [binding('display', ['account.info', 'display.name'])]),
      ).diagnostics,
    ).toMatchObject([{ firstAffectedSegment: 'account.info' }]);
  });

  it('resolves local schema references and rejects unresolved references', () => {
    const before = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/$defs/customer' } },
      $defs: { customer: schema(['name'], { name: { type: 'string' } }) },
    };
    const after = { ...before, required: [] };
    expect(compare(snapshot(before), snapshot(after)).diagnostics).toMatchObject([
      { firstAffectedSegment: 'customer' },
    ]);
    const unresolved = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/$defs/absent' } },
    };
    expect(compare(snapshot(unresolved), snapshot(unresolved))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('resolves and validates both local definition blocks independently', () => {
    const before = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/definitions/customer' } },
      $defs: { customer: schema(['name'], { name: { type: 'string' } }) },
      definitions: { customer: schema(['name'], { name: { type: 'string' } }) },
    };
    const after = {
      ...before,
      definitions: { customer: schema([], { name: { type: 'string' } }) },
    };
    expect(compare(snapshot(before), snapshot(after)).diagnostics).toMatchObject([
      { code: 'binding-became-optional', firstAffectedSegment: 'name' },
    ]);

    const invalidUnusedBlock = {
      ...before,
      definitions: { unsupported: { type: 'object', properties: {}, additionalProperties: true } },
    };
    expect(compare(snapshot(invalidUnusedBlock), snapshot(invalidUnusedBlock))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects definition blocks below the schema root', () => {
    const customer = schema(['name'], { name: { type: 'string' } });
    const invalidNestedSchemas = [
      schema(['customer'], { customer: { ...customer, $defs: 42 } }),
      {
        ...schema(['customer'], {
          customer: {
            ...customer,
            definitions: { bad: { anyOf: [{ type: 'string' }] } },
          },
        }),
      },
      {
        ...schema(['customer'], { customer }),
        $defs: { customer: { ...customer, definitions: { bad: { anyOf: [{ type: 'string' }] } } } },
      },
      {
        ...schema(['customer'], { customer }),
        definitions: { customer: { ...customer, $defs: { bad: { type: 'array' } } } },
      },
    ];

    for (const invalid of invalidNestedSchemas) {
      expect(compare(snapshot(invalid), snapshot(invalid))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});
