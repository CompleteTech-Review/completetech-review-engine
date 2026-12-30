import { describe, expect, it } from 'vitest';
import {
  compareModelTemplateBindingTypes,
  MODEL_TEMPLATE_BINDING_TYPES_VERSION,
  type ModelTemplateBindingEntry,
  type ModelTemplateBindingTypesSnapshot,
  type ModelTemplateInvocationBindings,
  type ModelTemplateVariableDeclaration,
} from '../src/model-template-binding-types.js';

const declSource = { file: 'prompts/review.ts', line: 10 };
const callerSource = { file: 'src/run-review.ts', line: 42 };

const decl = (
  name: string,
  type: string,
  overrides: Partial<ModelTemplateVariableDeclaration> = {},
): ModelTemplateVariableDeclaration => ({
  templateId: 'review',
  source: declSource,
  name,
  required: true,
  type,
  complete: true,
  ...overrides,
});

const binding = (
  name: string,
  type: string,
  overrides: Partial<ModelTemplateBindingEntry> = {},
): ModelTemplateBindingEntry => ({
  name,
  type,
  complete: true,
  ...overrides,
});

const invocation = (
  invocationId: string,
  bindings: readonly ModelTemplateBindingEntry[],
  overrides: Partial<ModelTemplateInvocationBindings> = {},
): ModelTemplateInvocationBindings => ({
  templateId: 'review',
  invocationId,
  source: callerSource,
  bindings,
  complete: true,
  dynamic: false,
  ...overrides,
});

const snapshot = (
  declarations: readonly ModelTemplateVariableDeclaration[],
  invocations: readonly ModelTemplateInvocationBindings[],
  complete = true,
): ModelTemplateBindingTypesSnapshot => ({
  complete,
  declarations,
  invocations,
});

describe('ModelGuard template binding type comparison', () => {
  it('detects newly incompatible primitive bindings when all required names still exist', () => {
    const before = snapshot(
      [decl('maxTokens', 'number'), decl('summary', 'string')],
      [invocation('primary', [binding('maxTokens', 'number'), binding('summary', 'string')])],
    );
    const after = snapshot(
      [decl('maxTokens', 'number'), decl('summary', 'string')],
      [invocation('primary', [binding('maxTokens', 'string'), binding('summary', 'string')])],
    );

    const result = compareModelTemplateBindingTypes(before, after);
    expect(MODEL_TEMPLATE_BINDING_TYPES_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'new-incompatible-binding-type',
          templateId: 'review',
          invocationId: 'primary',
          variable: 'maxTokens',
          expectedType: 'number',
          actualType: 'string',
          declarationSource: declSource,
          invocationSource: callerSource,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects newly incompatible bindings caused by a declaration type change', () => {
    const before = snapshot(
      [decl('strict', 'boolean')],
      [invocation('c1', [binding('strict', 'boolean')])],
    );
    const after = snapshot(
      [decl('strict', 'string')],
      [invocation('c1', [binding('strict', 'boolean')])],
    );

    const result = compareModelTemplateBindingTypes(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'new-incompatible-binding-type',
        templateId: 'review',
        invocationId: 'c1',
        variable: 'strict',
        expectedType: 'string',
        actualType: 'boolean',
        declarationSource: declSource,
        invocationSource: callerSource,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('scopes reused variable names by template identity', () => {
    const alphaDecl = decl('input', 'string', {
      templateId: 'alpha',
      source: { file: 'prompts/alpha.ts', line: 5 },
    });
    const betaDecl = decl('input', 'number', {
      templateId: 'beta',
      source: { file: 'prompts/beta.ts', line: 8 },
    });
    const before = snapshot(
      [alphaDecl, betaDecl],
      [
        invocation('caller', [binding('input', 'string')], {
          templateId: 'alpha',
          source: { file: 'src/alpha.ts', line: 12 },
        }),
        invocation('caller', [binding('input', 'number')], {
          templateId: 'beta',
          source: { file: 'src/beta.ts', line: 20 },
        }),
      ],
    );
    const after = snapshot(
      [alphaDecl, betaDecl],
      [
        invocation('caller', [binding('input', 'string')], {
          templateId: 'alpha',
          source: { file: 'src/alpha.ts', line: 12 },
        }),
        invocation('caller', [binding('input', 'boolean')], {
          templateId: 'beta',
          source: { file: 'src/beta.ts', line: 20 },
        }),
      ],
    );

    expect(compareModelTemplateBindingTypes(before, after).diagnostics).toEqual([
      {
        code: 'new-incompatible-binding-type',
        templateId: 'beta',
        invocationId: 'caller',
        variable: 'input',
        expectedType: 'number',
        actualType: 'boolean',
        declarationSource: { file: 'prompts/beta.ts', line: 8 },
        invocationSource: { file: 'src/beta.ts', line: 20 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes multiple callers of the same template', () => {
    const before = snapshot(
      [decl('limit', 'number')],
      [
        invocation('caller-a', [binding('limit', 'number')], {
          source: { file: 'src/a.ts', line: 10 },
        }),
        invocation('caller-b', [binding('limit', 'number')], {
          source: { file: 'src/b.ts', line: 22 },
        }),
      ],
    );
    const after = snapshot(
      [decl('limit', 'number')],
      [
        invocation('caller-a', [binding('limit', 'number')], {
          source: { file: 'src/a.ts', line: 10 },
        }),
        invocation('caller-b', [binding('limit', 'string')], {
          source: { file: 'src/b.ts', line: 22 },
        }),
      ],
    );

    expect(compareModelTemplateBindingTypes(before, after).diagnostics).toEqual([
      {
        code: 'new-incompatible-binding-type',
        templateId: 'review',
        invocationId: 'caller-b',
        variable: 'limit',
        expectedType: 'number',
        actualType: 'string',
        declarationSource: declSource,
        invocationSource: { file: 'src/b.ts', line: 22 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('allows optional omitted values and flags newly added incompatible bindings for them', () => {
    const optionalDecl = decl('tag', 'string', { required: false });
    const omitted = snapshot([optionalDecl], [invocation('c1', [])]);
    const stillOmitted = snapshot([optionalDecl], [invocation('c1', [])]);
    expect(compareModelTemplateBindingTypes(omitted, stillOmitted)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });

    const compatibleAdded = snapshot(
      [optionalDecl],
      [invocation('c1', [binding('tag', 'string')])],
    );
    expect(compareModelTemplateBindingTypes(omitted, compatibleAdded)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });

    const incompatibleAdded = snapshot(
      [optionalDecl],
      [invocation('c1', [binding('tag', 'number')])],
    );
    expect(compareModelTemplateBindingTypes(omitted, incompatibleAdded).diagnostics).toEqual([
      {
        code: 'new-incompatible-binding-type',
        templateId: 'review',
        invocationId: 'c1',
        variable: 'tag',
        expectedType: 'string',
        actualType: 'number',
        declarationSource: declSource,
        invocationSource: callerSource,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores pre-existing mismatches and fixed bindings', () => {
    const preExisting = snapshot(
      [decl('count', 'number')],
      [invocation('c1', [binding('count', 'string')])],
    );
    expect(compareModelTemplateBindingTypes(preExisting, preExisting)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });

    const fixed = snapshot(
      [decl('count', 'number')],
      [invocation('c1', [binding('count', 'number')])],
    );
    expect(compareModelTemplateBindingTypes(preExisting, fixed)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats duplicate declarations, invocations, and bindings as inconclusive', () => {
    const valid = snapshot(
      [decl('user', 'string')],
      [invocation('c1', [binding('user', 'string')])],
    );
    const dupDecl = snapshot(
      [decl('user', 'string'), decl('user', 'number')],
      [invocation('c1', [binding('user', 'string')])],
    );
    const dupInv = snapshot(
      [decl('user', 'string')],
      [
        invocation('c1', [binding('user', 'string')]),
        invocation('c1', [binding('user', 'string')]),
      ],
    );
    const dupBinding = snapshot(
      [decl('user', 'string')],
      [invocation('c1', [binding('user', 'string'), binding('user', 'string')])],
    );

    for (const candidate of [dupDecl, dupInv, dupBinding]) {
      expect(compareModelTemplateBindingTypes(valid, candidate)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('treats dynamic maps, implicit coercion, unsupported unions, and incomplete types as inconclusive', () => {
    const valid = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string')])],
    );
    const dynamicMap = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string')], { dynamic: true })],
    );
    const coercedBinding = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'number', { coerced: true })])],
    );
    const unionDecl = snapshot(
      [decl('value', 'string | number')],
      [invocation('c1', [binding('value', 'string')])],
    );
    const unionBinding = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string | null')])],
    );
    const incompleteDecl = snapshot(
      [decl('value', 'string', { complete: false })],
      [invocation('c1', [binding('value', 'string')])],
    );
    const incompleteBinding = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string', { complete: false })])],
    );
    const incompleteInvocation = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string')], { complete: false })],
    );
    const incompleteSnapshot = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string')])],
      false,
    );
    const unknownTemplate = snapshot(
      [decl('value', 'string')],
      [invocation('c1', [binding('value', 'string')], { templateId: 'other' })],
    );

    for (const candidate of [
      dynamicMap,
      coercedBinding,
      unionDecl,
      unionBinding,
      incompleteDecl,
      incompleteBinding,
      incompleteInvocation,
      incompleteSnapshot,
      unknownTemplate,
    ]) {
      expect(compareModelTemplateBindingTypes(valid, candidate)).toEqual({
        validatorVersion: '1.0.0',
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('rejects oversized inputs and extra properties as inconclusive', () => {
    const valid = snapshot([decl('v0', 'string')], [invocation('c1', [binding('v0', 'string')])]);
    const tooManyBindings = Array.from({ length: 501 }, (_, i) => binding(`v${i}`, 'string'));
    const oversized = snapshot([decl('v0', 'string')], [invocation('c1', tooManyBindings)]);
    expect(compareModelTemplateBindingTypes(valid, oversized)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    const withExtraField = {
      ...valid,
      declarations: [{ ...decl('v0', 'string'), promptBody: 'SECRET PROMPT TEXT' }],
    } as unknown as ModelTemplateBindingTypesSnapshot;
    const extraResult = compareModelTemplateBindingTypes(valid, withExtraField);
    expect(extraResult.status).toBe('inconclusive');
    expect(JSON.stringify(extraResult)).not.toContain('SECRET PROMPT TEXT');
  });

  it('sorts diagnostics deterministically and reports only identifiers, types and file references', () => {
    const before = snapshot(
      [
        decl('zeta', 'number', { templateId: 'b', source: { file: 'prompts/b.ts', line: 1 } }),
        decl('alpha', 'boolean', { templateId: 'a', source: { file: 'prompts/a.ts', line: 1 } }),
      ],
      [
        invocation('c2', [binding('zeta', 'number')], {
          templateId: 'b',
          source: { file: 'src/b.ts', line: 2 },
        }),
        invocation('c1', [binding('alpha', 'boolean')], {
          templateId: 'a',
          source: { file: 'src/a.ts', line: 2 },
        }),
      ],
    );
    const after = snapshot(
      [
        decl('zeta', 'number', { templateId: 'b', source: { file: 'prompts/b.ts', line: 1 } }),
        decl('alpha', 'boolean', { templateId: 'a', source: { file: 'prompts/a.ts', line: 1 } }),
      ],
      [
        invocation('c2', [binding('zeta', 'string')], {
          templateId: 'b',
          source: { file: 'src/b.ts', line: 2 },
        }),
        invocation('c1', [binding('alpha', 'null')], {
          templateId: 'a',
          source: { file: 'src/a.ts', line: 2 },
        }),
      ],
    );

    const result = compareModelTemplateBindingTypes(before, after);
    expect(result.status).toBe('complete');
    expect(
      result.diagnostics.map((d) =>
        d.code === 'inconclusive' ? '' : `${d.templateId}:${d.invocationId}:${d.variable}`,
      ),
    ).toEqual(['a:c1:alpha', 'b:c2:zeta']);
    for (const diagnostic of result.diagnostics) {
      expect(Object.keys(diagnostic).sort()).toEqual([
        'actualType',
        'code',
        'declarationSource',
        'evidenceLevel',
        'expectedType',
        'invocationId',
        'invocationSource',
        'templateId',
        'variable',
      ]);
    }
  });
});
