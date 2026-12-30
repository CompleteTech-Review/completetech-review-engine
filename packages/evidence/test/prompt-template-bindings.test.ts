import { describe, expect, it } from 'vitest';
import {
  comparePromptTemplateBindings,
  PROMPT_TEMPLATE_BINDINGS_VERSION,
  type PromptTemplateBindingsSnapshot,
} from '../src/prompt-template-bindings.js';

const location = { file: 'src/review.ts', line: 12 };
const declaration = (name: string, required: boolean, templateId = 'review') => ({
  templateId,
  source: location,
  name,
  required,
});
const snapshot = (
  declarations: PromptTemplateBindingsSnapshot['declarations'],
  names: readonly string[],
  options: Partial<PromptTemplateBindingsSnapshot['bindings'][number]> = {},
): PromptTemplateBindingsSnapshot => ({
  complete: true,
  declarations,
  bindings: [
    { templateId: 'review', source: location, names, complete: true, dynamic: false, ...options },
  ],
});

describe('ModelGuard prompt template binding diff', () => {
  it('finds newly required variables without an available binding and disappeared bindings', () => {
    const result = comparePromptTemplateBindings(
      snapshot([declaration('context', true), declaration('region', false)], ['context', 'region']),
      snapshot([declaration('context', true), declaration('region', true)], ['context']),
    );
    expect(PROMPT_TEMPLATE_BINDINGS_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'new-required-variable-unbound',
          templateId: 'review',
          file: 'src/review.ts',
          line: 12,
          variable: 'region',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'binding-disappeared',
          templateId: 'review',
          file: 'src/review.ts',
          line: 12,
          variable: 'region',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats duplicate declarations as inconclusive instead of choosing one', () => {
    const item = declaration('user', false);
    expect(
      comparePromptTemplateBindings(snapshot([item, item], ['user']), snapshot([item], ['user'])),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });

  it('scopes reused variable names to template identity and source location', () => {
    const first = declaration('input', false, 'alpha');
    const second = {
      ...declaration('input', false, 'beta'),
      source: { file: 'src/other.ts', line: 30 },
    };
    const before: PromptTemplateBindingsSnapshot = {
      complete: true,
      declarations: [first, second],
      bindings: [
        { templateId: 'alpha', source: location, names: ['input'], complete: true, dynamic: false },
        {
          templateId: 'beta',
          source: second.source,
          names: ['input'],
          complete: true,
          dynamic: false,
        },
      ],
    };
    const after: PromptTemplateBindingsSnapshot = {
      ...before,
      bindings: [before.bindings[0]!, { ...before.bindings[1]!, names: [] }],
    };
    expect(comparePromptTemplateBindings(before, after).diagnostics).toEqual([
      {
        code: 'binding-disappeared',
        templateId: 'beta',
        file: 'src/other.ts',
        line: 30,
        variable: 'input',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accepts a variable rename when each revision supplies its matching binding', () => {
    expect(
      comparePromptTemplateBindings(
        snapshot([declaration('oldName', true)], ['oldName']),
        snapshot([declaration('newName', true)], ['newName']),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('marks missing, incomplete, and dynamic binding evidence inconclusive', () => {
    const complete = snapshot([declaration('user', true)], ['user']);
    const cases: PromptTemplateBindingsSnapshot[] = [
      { ...complete, bindings: [] },
      { ...complete, complete: false },
      snapshot([declaration('user', true)], ['user'], { complete: false }),
      snapshot([declaration('user', true)], ['user'], { dynamic: true }),
    ];
    for (const candidate of cases) {
      expect(comparePromptTemplateBindings(complete, candidate)).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('marks an inventory with too many names inconclusive', () => {
    const names = Array.from({ length: 10_001 }, (_, index) => `v${index}`);
    const before = snapshot([declaration('user', true)], ['user']);
    const oversized: PromptTemplateBindingsSnapshot = {
      complete: true,
      declarations: [declaration('user', true)],
      bindings: [{ templateId: 'review', source: location, names, complete: true, dynamic: false }],
    };
    expect(comparePromptTemplateBindings(before, oversized)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('keeps diagnostics free of prompt bodies and bound values', () => {
    const body = 'SYSTEM PROMPT SECRET';
    const value = 'private user value';
    const result = comparePromptTemplateBindings(
      snapshot([declaration('user', false)], ['user']),
      snapshot([declaration('user', true)], [], { names: [] }),
    );
    expect(JSON.stringify(result)).not.toContain(body);
    expect(JSON.stringify(result)).not.toContain(value);
  });
});
