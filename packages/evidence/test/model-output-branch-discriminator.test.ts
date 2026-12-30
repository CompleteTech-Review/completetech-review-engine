import { describe, expect, it } from 'vitest';
import { compareModelOutputBranchDiscriminators } from '../src/model-output-branch-discriminator.js';

const branch = (tag: string, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties: { kind: { const: tag }, ...extra },
  required: ['kind'],
});
const union = (...branches: unknown[]) => ({ oneOf: branches });
const compare = (before: unknown, after: unknown) =>
  compareModelOutputBranchDiscriminators(before, after, 'kind');

describe('ModelGuard output branch discriminator delta', () => {
  it('matches alternatives by tag independent of branch order', () => {
    expect(
      compare(
        union(branch('created'), branch('deleted')),
        union(branch('deleted'), branch('created')),
      ),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('accepts a new unique alternative without treating reorder or additions as losses', () => {
    expect(
      compare(union(branch('created')), union(branch('new'), branch('created'))),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports removed tags, including a tag replaced by another tag', () => {
    expect(
      compare(union(branch('created'), branch('deleted')), union(branch('updated'))).diagnostics,
    ).toEqual([
      {
        code: 'removed-discriminator-tag',
        property: 'kind',
        tag: 'created',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-discriminator-tag',
        property: 'kind',
        tag: 'deleted',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports a previously unique tag that becomes ambiguous', () => {
    expect(
      compare(
        union(branch('created'), branch('deleted')),
        union(branch('created'), branch('created')),
      ).diagnostics,
    ).toEqual([
      {
        code: 'ambiguous-discriminator-tag',
        property: 'kind',
        tag: 'created',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-discriminator-tag',
        property: 'kind',
        tag: 'deleted',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reads only the direct discriminator property and ignores nested unrelated constants', () => {
    const before = union(
      branch('created', { payload: { type: 'object', properties: { kind: { const: 'old' } } } }),
    );
    const after = union(
      branch('created', { payload: { type: 'object', properties: { kind: { const: 'new' } } } }),
    );
    expect(compare(before, after)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('keeps unsupported compositions, optional or missing discriminators, and references inconclusive', () => {
    const valid = union(branch('created'));
    const invalid = [
      { anyOf: [branch('created')] },
      union({
        ...branch('created'),
        properties: { nested: { oneOf: [{ const: 'x' }] }, kind: { const: 'created' } },
      }),
      union({ ...branch('created'), required: [] }),
      union({
        type: 'object',
        properties: { payload: { const: 'created' } },
        required: ['payload'],
      }),
      union({ $ref: '#/$defs/Created' }),
      { oneOf: [branch('created')], $ref: '#/$defs/Union' },
    ];
    for (const candidate of invalid) {
      expect(compare(valid, candidate).status).toBe('inconclusive');
      expect(compare(candidate, valid).status).toBe('inconclusive');
    }
    expect(compare(union(branch('created'), branch('created')), valid).status).toBe('inconclusive');
  });

  it('uses bounded decoded input and returns inconclusive for malformed discriminator schemas', () => {
    const valid = union(branch('created'));
    for (const candidate of [
      union({ ...branch('created'), properties: { kind: { const: 1 } } }),
      union({
        ...branch('created'),
        properties: { kind: { const: 'created' } },
        required: ['kind', 'kind'],
      }),
    ])
      expect(compare(valid, candidate).status).toBe('inconclusive');
    const tooWide = union(...Array.from({ length: 1001 }, (_, index) => branch(`tag-${index}`)));
    expect(compare(valid, tooWide).status).toBe('inconclusive');
  });
});
