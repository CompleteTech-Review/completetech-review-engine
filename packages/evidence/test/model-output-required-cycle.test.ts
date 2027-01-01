import { describe, expect, it } from 'vitest';
import { analyzeModelOutputRequiredCycles } from '../src/model-output-required-cycle.js';

const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
const leaf = { type: 'string' };
const root = (
  properties: Record<string, unknown>,
  required: readonly string[],
  defs: Record<string, unknown>,
) => ({
  ...object(properties, required),
  $defs: defs,
});

describe('ModelGuard required output schema cycles', () => {
  it('finds self-reference along a required property with its location', () => {
    expect(
      analyzeModelOutputRequiredCycles(
        root({ node: ref('Node') }, ['node'], {
          Node: object({ next: ref('Node') }, ['next']),
        }),
      ),
    ).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'required-cycle',
          witness: [{ definition: 'Node', propertyPath: ['next'] }],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('finds a deterministic mutual recursion witness', () => {
    const input = root({ first: ref('A') }, ['first'], {
      A: object({ second: ref('B') }, ['second']),
      B: object({ back: ref('A') }, ['back']),
    });
    expect(analyzeModelOutputRequiredCycles(input).diagnostics).toContainEqual({
      code: 'required-cycle',
      witness: [
        { definition: 'A', propertyPath: ['second'] },
        { definition: 'B', propertyPath: ['back'] },
      ],
      evidenceLevel: 'model_inferred',
    });
    expect(analyzeModelOutputRequiredCycles(input)).toEqual(
      analyzeModelOutputRequiredCycles(input),
    );
  });

  it('keeps optional recursion separate from required cycles', () => {
    expect(
      analyzeModelOutputRequiredCycles(
        root({ item: ref('Item') }, ['item'], {
          Item: object({ next: ref('Item'), label: leaf }, ['label']),
        }),
      ).diagnostics,
    ).toContainEqual({
      code: 'optional-recursion',
      witness: [{ definition: 'Item', propertyPath: ['next'] }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports referenced-but-unreachable cycles separately', () => {
    expect(
      analyzeModelOutputRequiredCycles(
        root({ value: leaf }, ['value'], {
          A: object({ next: ref('B') }, ['next']),
          B: object({ back: ref('A') }, ['back']),
        }),
      ).diagnostics,
    ).toContainEqual({
      code: 'unreachable-cycle',
      witness: [
        { definition: 'A', propertyPath: ['next'] },
        { definition: 'B', propertyPath: ['back'] },
      ],
      evidenceLevel: 'model_inferred',
    });
  });

  it('accepts a finite deeply nested chain without reporting a cycle', () => {
    const defs: Record<string, unknown> = {};
    for (let index = 0; index < 16; index++) {
      defs[`Level${index}`] = object(
        index === 15 ? { value: leaf } : { child: ref(`Level${index + 1}`) },
        index === 15 ? ['value'] : ['child'],
      );
    }
    expect(
      analyzeModelOutputRequiredCycles(root({ start: ref('Level0') }, ['start'], defs)),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('is inconclusive when unsupported or nullable shapes can affect the proof', () => {
    const badSchemas = [
      root({ child: { oneOf: [ref('A'), { type: 'null' }] }, other: leaf }, ['child'], {
        A: object({}, []),
      }),
      root({ child: ref('Missing') }, ['child'], {}),
      { ...root({}, [], {}), anyOf: [{ type: 'object', properties: {} }] },
      root({ child: { allOf: [object({}, [])] } }, ['child'], {}),
    ];
    for (const schema of badSchemas)
      expect(analyzeModelOutputRequiredCycles(schema).status).toBe('inconclusive');
  });
});
