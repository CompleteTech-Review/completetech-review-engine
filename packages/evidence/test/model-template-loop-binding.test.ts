import { describe, expect, it } from 'vitest';
import {
  compareModelTemplateLoopBindings as compare,
  type ModelTemplateLoopNode,
  type ModelTemplateLoopSnapshot,
} from '../src/model-template-loop-binding.js';

const loop = (
  loopId: string,
  variable: string,
  collectionId: string,
  children: ModelTemplateLoopNode[],
): ModelTemplateLoopNode => ({
  kind: 'loop',
  loopId,
  variable,
  collectionId,
  children,
});

const placeholder = (occurrenceId: string, variable: string): ModelTemplateLoopNode => ({
  kind: 'placeholder',
  occurrenceId,
  variable,
});

const snapshot = (
  nodes: ModelTemplateLoopNode[],
  templateId = 'review-template',
): ModelTemplateLoopSnapshot => ({
  templateId,
  nodes,
});

const complete = { status: 'complete', evidenceLevel: 'model_inferred' };

describe('compareModelTemplateLoopBindings', () => {
  it('detects shadowing when an inner loop reuses an outer variable name for a retained reference', () => {
    const before = snapshot([
      loop('outer-orders', 'item', 'orders', [
        loop('inner-lines', 'line', 'order-lines', [
          placeholder('summary-item', 'item'),
          placeholder('line-item', 'line'),
        ]),
      ]),
    ]);
    const after = snapshot([
      loop('outer-orders', 'item', 'orders', [
        loop('inner-lines', 'item', 'order-lines', [
          placeholder('summary-item', 'item'),
          placeholder('line-item', 'item'),
        ]),
      ]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      ...complete,
      diagnostics: [
        {
          code: 'loop-variable-shadowed',
          templateId: 'review-template',
          occurrenceId: 'summary-item',
          oldBinding: {
            loopId: 'outer-orders',
            variable: 'item',
            collectionId: 'orders',
          },
          newBinding: {
            loopId: 'inner-lines',
            variable: 'item',
            collectionId: 'order-lines',
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('allows a safe coordinated variable rename that preserves collection identities', () => {
    const before = snapshot([
      loop('outer-orders', 'item', 'orders', [
        loop('inner-lines', 'line', 'order-lines', [
          placeholder('summary-item', 'item'),
          placeholder('line-item', 'line'),
        ]),
      ]),
    ]);
    const after = snapshot([
      loop('outer-orders', 'order', 'orders', [
        loop('inner-lines', 'item', 'order-lines', [
          placeholder('summary-item', 'order'),
          placeholder('line-item', 'item'),
        ]),
      ]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      ...complete,
      diagnostics: [],
    });
  });

  it('keeps unchanged siblings after leaving a shadowing inner loop bound to the outer scope', () => {
    const before = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('before-inner', 'item'),
        loop('inner-lines', 'line', 'order-lines', [placeholder('inside-inner', 'item')]),
        placeholder('after-inner', 'item'),
      ]),
    ]);
    const after = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('before-inner', 'item'),
        loop('inner-lines', 'item', 'order-lines', [placeholder('inside-inner', 'item')]),
        placeholder('after-inner', 'item'),
      ]),
    ]);

    const result = compare(before, after);
    expect(result).toMatchObject(complete);
    expect(result.diagnostics).toEqual([
      {
        code: 'loop-variable-shadowed',
        templateId: 'review-template',
        occurrenceId: 'inside-inner',
        oldBinding: {
          loopId: 'outer-orders',
          variable: 'item',
          collectionId: 'orders',
        },
        newBinding: {
          loopId: 'inner-lines',
          variable: 'item',
          collectionId: 'order-lines',
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('distinguishes repeated placeholder text by stable occurrence identity', () => {
    const before = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('item-header', 'item'),
        loop('inner-lines', 'line', 'order-lines', [placeholder('item-detail', 'item')]),
      ]),
    ]);
    const after = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('item-header', 'item'),
        loop('inner-lines', 'item', 'order-lines', [placeholder('item-detail', 'item')]),
      ]),
    ]);

    const result = compare(before, after);
    expect(result).toMatchObject(complete);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'loop-variable-shadowed',
      occurrenceId: 'item-detail',
    });
  });

  it('returns inconclusive when occurrence correspondence is missing between snapshots', () => {
    const before = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('summary-item', 'item'),
        placeholder('extra-item', 'item'),
      ]),
    ]);
    const after = snapshot([
      loop('outer-orders', 'item', 'orders', [placeholder('summary-item', 'item')]),
    ]);

    expect(compare(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive when templateId differs or occurrence/loop IDs are duplicated', () => {
    const base = snapshot([
      loop('outer-orders', 'item', 'orders', [placeholder('summary-item', 'item')]),
    ]);
    const differentTemplate = snapshot(
      [loop('outer-orders', 'item', 'orders', [placeholder('summary-item', 'item')])],
      'other-template',
    );
    expect(compare(base, differentTemplate)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const dupOccurrence = snapshot([
      loop('outer-orders', 'item', 'orders', [
        placeholder('dup', 'item'),
        placeholder('dup', 'item'),
      ]),
    ]);
    expect(compare(dupOccurrence, dupOccurrence)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const dupLoop = snapshot([
      loop('same-loop', 'item', 'orders', [placeholder('p1', 'item')]),
      loop('same-loop', 'item', 'orders', [placeholder('p2', 'item')]),
    ]);
    expect(compare(dupLoop, dupLoop)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns inconclusive on excessive loop nesting', () => {
    let nested: ModelTemplateLoopNode = placeholder('deep-ref', 'v0');
    for (let i = 6; i >= 0; i--) {
      nested = loop(`loop-${i}`, `v${i}`, `col-${i}`, [nested]);
    }
    const deep = snapshot([nested]);

    expect(compare(deep, deep)).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
