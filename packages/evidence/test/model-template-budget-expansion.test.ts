import { describe, expect, it } from 'vitest';
import {
  compareModelTemplateBudgetExpansion,
  type ModelTemplate,
  type ModelTemplateBindingEstimate,
} from '../src/model-template-budget-expansion.js';

const template = (id: string, segments: ModelTemplate['segments']): ModelTemplate => ({
  templateId: id,
  segments,
});
const binding = (name: string) => ({ kind: 'binding', name });
const literal = (tokenEstimate?: number) => ({
  kind: 'literal',
  ...(tokenEstimate === undefined ? {} : { tokenEstimate }),
});
const compare = (
  before: readonly ModelTemplate[],
  after: readonly ModelTemplate[],
  estimates: readonly ModelTemplateBindingEstimate[],
  budget = 10,
) => compareModelTemplateBudgetExpansion({ before, after, estimates, budget });

describe('ModelGuard template budget expansion', () => {
  it('attributes a duplicated expensive binding by multiplicity and reports a budget crossing', () => {
    const result = compare(
      [template('review', [binding('context')])],
      [template('review', [binding('context'), binding('context')])],
      [{ templateId: 'review', name: 'context', tokens: 7 }],
    );
    expect(result.status).toBe('complete');
    expect(result.comparisons[0]).toMatchObject({
      templateId: 'review',
      orderChanged: true,
      bindings: [{ name: 'context', beforeCount: 1, afterCount: 2, countDelta: 1, tokenDelta: 7 }],
      beforeTotal: 7,
      afterTotal: 14,
      budgetCrossing: 'crossed',
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports order changes while preserving multiplicity and estimate', () => {
    const result = compare(
      [template('review', [binding('a'), binding('b')])],
      [template('review', [binding('b'), binding('a')])],
      [
        { templateId: 'review', name: 'a', tokens: 2 },
        { templateId: 'review', name: 'b', tokens: 3 },
      ],
    );
    expect(result.comparisons[0]).toMatchObject({
      orderChanged: true,
      beforeTotal: 5,
      afterTotal: 5,
      budgetCrossing: 'none',
    });
  });

  it('keeps literal estimates separate when their reduction offsets binding growth', () => {
    const result = compare(
      [template('review', [binding('context'), literal(8)])],
      [template('review', [binding('context'), binding('context'), literal(1)])],
      [{ templateId: 'review', name: 'context', tokens: 7 }],
      15,
    );
    expect(result.comparisons[0]).toMatchObject({
      bindings: [{ name: 'context', countDelta: 1, tokenDelta: 7 }],
      literals: { beforeTokens: 8, afterTokens: 1, tokenDelta: -7 },
      beforeTotal: 15,
      afterTotal: 15,
      budgetCrossing: 'none',
    });
  });

  it('scopes identical binding names to separate templates', () => {
    const result = compare(
      [template('alpha', [binding('input')]), template('beta', [binding('input')])],
      [
        template('alpha', [binding('input'), binding('input')]),
        template('beta', [binding('input')]),
      ],
      [
        { templateId: 'alpha', name: 'input', tokens: 2 },
        { templateId: 'beta', name: 'input', tokens: 9 },
      ],
    );
    expect(result.comparisons.map((entry) => entry.afterTotal)).toEqual([4, 9]);
    expect(result.comparisons.map((entry) => entry.templateId)).toEqual(['alpha', 'beta']);
  });

  it('keeps missing estimates distinct from zero and withholds totals and budget crossings', () => {
    const result = compare(
      [template('review', [binding('missing'), binding('free')])],
      [template('review', [binding('missing'), binding('free')])],
      [{ templateId: 'review', name: 'free', tokens: 0 }],
    );
    expect(result.comparisons[0]).toMatchObject({
      bindings: [
        { name: 'free', beforeCount: 1, afterCount: 1, beforeTokens: 0 },
        { name: 'missing', beforeTokens: null },
      ],
      beforeTotal: null,
      afterTotal: null,
      budgetCrossing: 'unknown',
    });
  });

  it('returns inconclusive on additive overflow', () => {
    const result = compare(
      [template('review', [binding('x'), binding('x')])],
      [template('review', [binding('x'), binding('x')])],
      [{ templateId: 'review', name: 'x', tokens: Number.MAX_SAFE_INTEGER }],
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      comparisons: [],
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
