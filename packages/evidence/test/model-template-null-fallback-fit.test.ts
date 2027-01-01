import { describe, expect, it } from 'vitest';
import {
  MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION,
  compareModelTemplateNullFallbackFit as compare,
  type ModelTemplateFallbackMode,
} from '../src/model-template-null-fallback-fit.js';

const schema = (required: string[], properties: Record<string, unknown>) => ({
  type: 'object',
  required,
  properties,
});

const binding = (
  input: string,
  path: string[],
  options: {
    templateId?: string;
    acceptsNull?: boolean;
    fallback?: ModelTemplateFallbackMode;
  } = {},
) => ({
  templateId: options.templateId ?? 'review-template',
  input,
  path,
  acceptsNull: options.acceptsNull ?? false,
  fallback: options.fallback ?? 'none',
});

const snapshot = (
  schemaValue: unknown,
  bindings = [binding('customerName', ['customer', 'name'])],
) => ({ schema: schemaValue, bindings });

const complete = {
  validatorVersion: MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION,
  status: 'complete' as const,
  evidenceLevel: 'model_inferred' as const,
};

const inconclusiveResult = {
  validatorVersion: MODEL_TEMPLATE_NULL_FALLBACK_FIT_VERSION,
  status: 'inconclusive' as const,
  evidenceLevel: 'model_inferred' as const,
  diagnostics: [{ code: 'inconclusive' as const, evidenceLevel: 'model_inferred' as const }],
};

describe('compareModelTemplateNullFallbackFit', () => {
  it('reports a required leaf that becomes explicitly nullable for a non-null input', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema(['customer'], {
      customer: schema(['name'], { name: { type: ['string', 'null'] } }),
    });

    expect(
      compare(
        snapshot(before, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
        snapshot(after, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'unhandled-null-reachable',
          templateId: 'review-template',
          input: 'customerName',
          leafSegment: 'name',
          fallback: 'missing_only',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('supports null-only and reversed-order nullable leaf schemas', () => {
    const before = schema(['note'], { note: { type: 'string' } });
    const afterReversed = schema(['note'], { note: { type: ['null', 'integer'] } });
    const afterNullOnly = schema(['note'], { note: { type: 'null' } });

    expect(
      compare(
        snapshot(before, [binding('note', ['note'])]),
        snapshot(afterReversed, [binding('note', ['note'])]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'review-template',
        input: 'note',
        leafSegment: 'note',
        fallback: 'none',
        evidenceLevel: 'model_inferred',
      },
    ]);

    expect(
      compare(
        snapshot(before, [binding('note', ['note'])]),
        snapshot(afterNullOnly, [binding('note', ['note'])]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'review-template',
        input: 'note',
        leafSegment: 'note',
        fallback: 'none',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports a default change alone from missing_and_null to missing_only or none', () => {
    const nullable = schema(['customer'], {
      customer: schema(['name'], { name: { type: ['string', 'null'] } }),
    });

    expect(
      compare(
        snapshot(nullable, [
          binding('a', ['customer', 'name'], { fallback: 'missing_and_null' }),
          binding('b', ['customer', 'name'], { fallback: 'missing_and_null' }),
        ]),
        snapshot(nullable, [
          binding('a', ['customer', 'name'], { fallback: 'missing_only' }),
          binding('b', ['customer', 'name'], { fallback: 'none' }),
        ]),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'unhandled-null-reachable',
          templateId: 'review-template',
          input: 'a',
          leafSegment: 'name',
          fallback: 'missing_only',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'unhandled-null-reachable',
          templateId: 'review-template',
          input: 'b',
          leafSegment: 'name',
          fallback: 'none',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report when a default absorbs both missing and null or input accepts null', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema(['customer'], {
      customer: schema(['name'], { name: { type: ['string', 'null'] } }),
    });

    expect(
      compare(
        snapshot(before, [
          binding('both', ['customer', 'name'], { fallback: 'missing_and_null' }),
          binding('nullableInput', ['customer', 'name'], {
            acceptsNull: true,
            fallback: 'missing_only',
          }),
        ]),
        snapshot(after, [
          binding('both', ['customer', 'name'], { fallback: 'missing_and_null' }),
          binding('nullableInput', ['customer', 'name'], {
            acceptsNull: true,
            fallback: 'missing_only',
          }),
        ]),
      ),
    ).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('distinguishes present null on a required path from a missing optional path', () => {
    const optionalNullable = schema(['customer'], {
      customer: schema([], { name: { type: ['string', 'null'] } }),
    });
    const requiredNullable = schema(['customer'], {
      customer: schema(['name'], { name: { type: ['string', 'null'] } }),
    });

    // Optional nullable in both snapshots is not a required-path null exposure here.
    expect(
      compare(
        snapshot(optionalNullable, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
        snapshot(optionalNullable, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
      ).diagnostics,
    ).toEqual([]);

    // Making the nullable leaf required exposes present null to a missing_only default.
    expect(
      compare(
        snapshot(optionalNullable, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
        snapshot(requiredNullable, [
          binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
        ]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'review-template',
        input: 'customerName',
        leafSegment: 'name',
        fallback: 'missing_only',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not re-report an already unhandled nullable leaf when fallback shifts from none to missing_only', () => {
    const nullable = schema(['name'], { name: { type: ['string', 'null'] } });
    expect(
      compare(
        snapshot(nullable, [binding('name', ['name'], { fallback: 'none' })]),
        snapshot(nullable, [binding('name', ['name'], { fallback: 'missing_only' })]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps literal dotted keys as single path segments', () => {
    const before = schema(['account.info'], {
      'account.info': schema(['display.name'], { 'display.name': { type: 'string' } }),
    });
    const after = schema(['account.info'], {
      'account.info': schema(['display.name'], { 'display.name': { type: ['string', 'null'] } }),
    });

    expect(
      compare(
        snapshot(before, [binding('display', ['account.info', 'display.name'])]),
        snapshot(after, [binding('display', ['account.info', 'display.name'])]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'review-template',
        input: 'display',
        leafSegment: 'display.name',
        fallback: 'none',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('evaluates shared paths across templates independently and sorts diagnostics deterministically', () => {
    const before = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });
    const after = schema(['customer'], {
      customer: schema(['name'], { name: { type: ['string', 'null'] } }),
    });
    const bindings = [
      binding('zeta', ['customer', 'name'], { templateId: 'tmpl-b', fallback: 'missing_only' }),
      binding('alpha', ['customer', 'name'], { templateId: 'tmpl-b', fallback: 'none' }),
      binding('safe', ['customer', 'name'], {
        templateId: 'tmpl-a',
        fallback: 'missing_and_null',
      }),
      binding('beta', ['customer', 'name'], { templateId: 'tmpl-a', fallback: 'missing_only' }),
    ];

    expect(compare(snapshot(before, bindings), snapshot(after, bindings)).diagnostics).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'tmpl-a',
        input: 'beta',
        leafSegment: 'name',
        fallback: 'missing_only',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unhandled-null-reachable',
        templateId: 'tmpl-b',
        input: 'alpha',
        leafSegment: 'name',
        fallback: 'none',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unhandled-null-reachable',
        templateId: 'tmpl-b',
        input: 'zeta',
        leafSegment: 'name',
        fallback: 'missing_only',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('resolves local $defs and definitions references and rejects unresolved or cyclic refs', () => {
    const before = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/$defs/customer' } },
      $defs: {
        customer: schema(['name'], { name: { $ref: '#/definitions/name' } }),
      },
      definitions: {
        name: { type: 'string' },
      },
    };
    const after = {
      ...before,
      definitions: {
        name: { type: ['string', 'null'] },
      },
    };
    expect(compare(snapshot(before), snapshot(after)).diagnostics).toEqual([
      {
        code: 'unhandled-null-reachable',
        templateId: 'review-template',
        input: 'customerName',
        leafSegment: 'name',
        fallback: 'none',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const unresolved = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/$defs/missing' } },
    };
    expect(compare(snapshot(unresolved), snapshot(unresolved))).toEqual(inconclusiveResult);

    const cyclic = {
      type: 'object',
      required: ['customer'],
      properties: { customer: { $ref: '#/$defs/a' } },
      $defs: {
        a: { $ref: '#/$defs/b' },
        b: { $ref: '#/$defs/a' },
      },
    };
    expect(compare(snapshot(cyclic), snapshot(cyclic))).toEqual(inconclusiveResult);
  });

  it('rejects unsupported schema branches as inconclusive', () => {
    const unsupportedSchemas = [
      schema(['customer'], { customer: { anyOf: [{ type: 'string' }, { type: 'null' }] } }),
      schema(['customer'], { customer: { oneOf: [{ type: 'string' }, { type: 'null' }] } }),
      schema(['customer'], { customer: { allOf: [{ type: 'string' }] } }),
      schema(['customer'], { customer: { type: 'string', nullable: true } }),
      schema(['customer'], { customer: { type: 'array', items: { type: 'string' } } }),
      schema(['customer'], { customer: { type: ['string', 'number'] } }),
      schema(['customer'], { customer: { type: ['object', 'null'], properties: {} } }),
      schema(['customer'], { customer: { type: ['string', 'null', 'number'] } }),
      schema(['customer'], { customer: { type: ['string', 'string'] } }),
      schema(['customer'], {
        customer: { type: 'object', properties: {}, additionalProperties: false },
      }),
      schema(['customer'], {
        customer: schema(['name'], { name: { type: 'string' }, $defs: {} }),
      }),
    ];

    for (const invalid of unsupportedSchemas) {
      expect(compare(snapshot(invalid), snapshot(invalid))).toEqual(inconclusiveResult);
    }
  });

  it('rejects missing properties, object leaves, duplicate identities, invalid fallback modes, and extra keys', () => {
    const valid = schema(['customer'], {
      customer: schema(['name'], { name: { type: 'string' } }),
    });

    // Missing property
    expect(
      compare(
        snapshot(valid, [binding('customerName', ['customer', 'missing'])]),
        snapshot(valid, [binding('customerName', ['customer', 'missing'])]),
      ),
    ).toEqual(inconclusiveResult);

    // Binding targets an object rather than a leaf
    expect(
      compare(
        snapshot(valid, [binding('customerObj', ['customer'])]),
        snapshot(valid, [binding('customerObj', ['customer'])]),
      ),
    ).toEqual(inconclusiveResult);

    // Duplicate (templateId, input) identity
    const dup = [
      binding('customerName', ['customer', 'name']),
      binding('customerName', ['customer', 'name'], { fallback: 'missing_only' }),
    ];
    expect(compare(snapshot(valid, dup), snapshot(valid, dup))).toEqual(inconclusiveResult);

    // Invalid fallback mode
    const badFallback = [
      {
        templateId: 'review-template',
        input: 'customerName',
        path: ['customer', 'name'],
        acceptsNull: false,
        fallback: 'engine_default' as ModelTemplateFallbackMode,
      },
    ];
    expect(compare(snapshot(valid, badFallback), snapshot(valid, badFallback))).toEqual(
      inconclusiveResult,
    );

    // Extra property on binding
    const extraKey = [
      {
        ...binding('customerName', ['customer', 'name']),
        evidenceLevel: 'verified',
      },
    ];
    expect(
      compare(
        snapshot(valid, extraKey as unknown as ReturnType<typeof binding>[]),
        snapshot(valid, extraKey as unknown as ReturnType<typeof binding>[]),
      ),
    ).toEqual(inconclusiveResult);

    // Exceeds binding limit
    const tooMany = Array.from({ length: 2_001 }, (_, idx) =>
      binding(`input_${idx}`, ['customer', 'name']),
    );
    expect(compare(snapshot(valid, tooMany), snapshot(valid, tooMany))).toEqual(inconclusiveResult);
  });

  it('rejects cyclic snapshots, hostile getters, and excessive nesting depth', () => {
    const valid = schema(['name'], { name: { type: 'string' } });

    const cyclic: Record<string, unknown> = { schema: valid, bindings: [] };
    cyclic.self = cyclic;
    expect(compare(cyclic as unknown as ReturnType<typeof snapshot>, snapshot(valid))).toEqual(
      inconclusiveResult,
    );

    const getterSnapshot = {};
    Object.defineProperty(getterSnapshot, 'schema', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(
      compare(getterSnapshot as unknown as ReturnType<typeof snapshot>, snapshot(valid)),
    ).toEqual(inconclusiveResult);

    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 14; i++) deep = schema(['next'], { next: deep });
    expect(
      compare(
        snapshot(deep, [binding('leaf', Array(14).fill('next'))]),
        snapshot(deep, [binding('leaf', Array(14).fill('next'))]),
      ),
    ).toEqual(inconclusiveResult);
  });
});
