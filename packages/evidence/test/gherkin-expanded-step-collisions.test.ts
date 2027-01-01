import { describe, expect, it } from 'vitest';
import {
  findGherkinExpandedStepCollisions,
  GHERKIN_EXPANDED_STEP_COLLISIONS_VERSION,
} from '../src/gherkin-expanded-step-collisions.js';
import type { GherkinExampleBindingOutline } from '../src/gherkin-example-bindings.js';

const outline: GherkinExampleBindingOutline = {
  path: 'features/sample.feature',
  line: 1,
  name: 'expanded outline',
  references: [{ kind: 'issue', identifier: 'acme/shop#1' }],
  steps: [{ line: 2, text: 'Given <left><right>', placeholders: ['left', 'right'] }],
  examples: [
    {
      line: 10,
      headers: ['left', 'right', 'unused'],
      rows: [
        { line: 11, cells: ['a', 'bc', 'x'] },
        { line: 12, cells: ['ab', 'c', 'y'] },
        { line: 13, cells: ['a', 'bc', 'x'] },
        { line: 14, cells: ['a', 'bc'] },
      ],
    },
  ],
};

describe('gherkin expanded step collisions', () => {
  it('groups distinct tuples by the complete ordered expansion and keeps duplicate row locations', () => {
    const result = findGherkinExpandedStepCollisions({ outlines: [outline] });
    expect(result.version).toBe(GHERKIN_EXPANDED_STEP_COLLISIONS_VERSION);
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]).toMatchObject({
      path: 'features/sample.feature',
      outlineLine: 1,
      references: [{ kind: 'issue', identifier: 'acme/shop#1' }],
      unusedColumns: ['unused'],
      evidenceLevel: 'model_inferred',
    });
    expect(result.collisions[0]?.inputTuples).toEqual([
      {
        index: 0,
        rows: [
          { examplesLine: 10, rowLine: 11, inputTupleIndex: 0 },
          { examplesLine: 10, rowLine: 13, inputTupleIndex: 0 },
        ],
      },
      { index: 1, rows: [{ examplesLine: 10, rowLine: 12, inputTupleIndex: 1 }] },
    ]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['ragged_row']);
    expect(JSON.stringify(result)).not.toContain('bc');
    expect(JSON.stringify(result)).not.toContain('unused-value');
    expect(result.representsTestExecution).toBe(false);
  });

  it('substitutes caller identified placeholders once and respects reordered headers', () => {
    const result = findGherkinExpandedStepCollisions({
      outlines: [
        {
          ...outline,
          steps: [{ line: 2, text: '<first>|<second>|<first>', placeholders: ['first', 'second'] }],
          examples: [
            {
              line: 20,
              headers: ['second', 'extra', 'first'],
              rows: [
                { line: 21, cells: ['<first>', 'one', 'x'] },
                { line: 22, cells: ['<first>', 'two', 'x'] },
              ],
            },
          ],
        },
      ],
    });
    // Cell content resembling a placeholder is not expanded recursively. The unused
    // column makes these tuples distinct even though it does not affect the steps.
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]?.unusedColumns).toEqual(['extra']);
    expect(result.collisions[0]?.inputTuples).toHaveLength(2);
  });

  it('keeps step boundaries, outlines, and requirement scopes distinct', () => {
    const base = {
      ...outline,
      steps: [{ line: 2, text: '<first><second>', placeholders: ['first', 'second'] }],
      examples: [
        {
          line: 10,
          headers: ['first', 'second'],
          rows: [
            { line: 11, cells: ['a', 'bc'] },
            { line: 12, cells: ['ab', 'c'] },
          ],
        },
        {
          line: 20,
          headers: ['first', 'second'],
          references: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' }],
          rows: [
            { line: 21, cells: ['a', 'bc'] },
            { line: 22, cells: ['ab', 'c'] },
          ],
        },
      ],
    } satisfies GherkinExampleBindingOutline;
    const differentBoundary = {
      ...base,
      line: 30,
      steps: [
        { line: 31, text: '<first>', placeholders: ['first'] },
        { line: 32, text: '<second>', placeholders: ['second'] },
      ],
    };
    const result = findGherkinExpandedStepCollisions({ outlines: [base, differentBoundary] });
    expect(result.collisions).toHaveLength(2);
    expect(result.collisions.map((collision) => collision.references)).toEqual([
      [{ kind: 'issue', identifier: 'acme/shop#1' }],
      [
        { kind: 'issue', identifier: 'acme/shop#1' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-1' },
      ],
    ]);
  });

  it('does not report literal duplicate rows as collisions', () => {
    const duplicateOnly = {
      ...outline,
      examples: [
        {
          line: 10,
          headers: ['left', 'right'],
          rows: [
            { line: 11, cells: ['a', 'b'] },
            { line: 12, cells: ['a', 'b'] },
          ],
        },
      ],
    };
    expect(findGherkinExpandedStepCollisions({ outlines: [duplicateOnly] }).collisions).toEqual([]);
  });
});
