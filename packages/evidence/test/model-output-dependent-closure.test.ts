import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION,
  compareModelOutputDependentClosure,
} from '../src/model-output-dependent-closure.js';

const object = (
  properties: Record<string, unknown>,
  options: {
    required?: string[];
    dependentRequired?: Record<string, string[]>;
    closed?: boolean;
  } = {},
) => ({
  type: 'object',
  properties,
  ...(options.required ? { required: options.required } : {}),
  ...(options.dependentRequired ? { dependentRequired: options.dependentRequired } : {}),
  ...(options.closed ? { additionalProperties: false } : {}),
});
const leaf = { type: 'string' };
const result = (diagnostics: unknown[]) => ({
  validatorVersion: MODEL_OUTPUT_DEPENDENT_CLOSURE_VERSION,
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics,
});

describe('ModelGuard dependentRequired closed-object closure', () => {
  it('finds a transitive newly required undeclared companion and preserves one chain', () => {
    const before = object(
      { trigger: leaf, middle: leaf },
      { dependentRequired: { trigger: ['middle'] } },
    );
    const after = object(
      { trigger: leaf, middle: leaf },
      {
        dependentRequired: { trigger: ['middle'], middle: ['missing'] },
        closed: true,
      },
    );
    expect(compareModelOutputDependentClosure(before, after)).toEqual(
      result([
        {
          code: 'impossible-required-companion',
          path: [],
          trigger: 'middle',
          requiredProperty: 'missing',
          chain: ['middle', 'missing'],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'impossible-required-companion',
          path: [],
          trigger: 'trigger',
          requiredProperty: 'missing',
          chain: ['trigger', 'middle', 'missing'],
          evidenceLevel: 'model_inferred',
        },
      ]),
    );
  });

  it('handles fully declared dependency cycles without reporting a missing companion', () => {
    const schema = object(
      { a: leaf, b: leaf },
      { dependentRequired: { a: ['b'], b: ['a'] }, closed: true },
    );
    expect(compareModelOutputDependentClosure(schema, schema)).toEqual(result([]));
  });

  it('checks optional retained triggers when present, while ignoring absent dependency paths', () => {
    const before = object({ trigger: leaf, known: leaf });
    const after = object(
      { trigger: leaf, known: leaf },
      { dependentRequired: { trigger: ['missing'] }, closed: true },
    );
    expect(compareModelOutputDependentClosure(before, after).diagnostics).toEqual([
      {
        code: 'impossible-required-companion',
        path: [],
        trigger: 'trigger',
        requiredProperty: 'missing',
        chain: ['trigger', 'missing'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report an undeclared companion on an open object', () => {
    const before = object({ trigger: leaf });
    const after = object({ trigger: leaf }, { dependentRequired: { trigger: ['extra'] } });
    expect(compareModelOutputDependentClosure(before, after)).toEqual(result([]));
  });

  it('keeps sibling nested paths separate', () => {
    const before = object({ left: object({ trigger: leaf }), right: object({ trigger: leaf }) });
    const after = object({
      left: object(
        { trigger: leaf },
        { dependentRequired: { trigger: ['missing'] }, closed: true },
      ),
      right: object(
        { trigger: leaf },
        { dependentRequired: { trigger: ['missing'] }, closed: true },
      ),
    });
    expect(compareModelOutputDependentClosure(before, after).diagnostics).toMatchObject([
      { path: ['left'], trigger: 'trigger', chain: ['trigger', 'missing'] },
      { path: ['right'], trigger: 'trigger', chain: ['trigger', 'missing'] },
    ]);
  });

  it.each([
    ['unresolved reference', { type: 'object', properties: { trigger: leaf }, $ref: '#/$defs/x' }],
    ['unsupported composition', { type: 'object', properties: { trigger: leaf }, anyOf: [] }],
  ])('is inconclusive for %s', (_label, schema) => {
    expect(compareModelOutputDependentClosure(schema, schema)).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
