import { describe, expect, it } from 'vitest';
import { compareCargoOptionalFeatureRemovals } from '../src/cargo-optional-feature-removal.js';

const obs = (id: string, features?: Record<string, string[]>, members = [id]) => ({
  source: 'tool' as const,
  trusted: true,
  metadata: {
    packages: [{ id, ...(features === undefined ? {} : { features }) }],
    workspace_members: members,
  },
});
const pair = (
  base: ReturnType<typeof obs>,
  head: ReturnType<typeof obs>,
  baseId: string,
  headId: string,
) =>
  compareCargoOptionalFeatureRemovals({
    base,
    head,
    correspondence: [{ canonicalId: 'crate', basePackageId: baseId, headPackageId: headId }],
  });

describe('Cargo optional feature removal', () => {
  it('reports a removed unused declared feature by key', () => {
    const result = pair(
      obs('old', { default: [], unused_public_switch: [] }),
      obs('new', { default: [] }),
      'old',
      'new',
    );
    expect(result.status).toBe('compared');
    expect(result.removals).toEqual([
      {
        package: 'crate',
        feature: 'unused_public_switch',
        basePackageId: 'old',
        headPackageId: 'new',
      },
    ]);
  });

  it('treats an empty declared feature as present', () => {
    expect(
      pair(obs('old', { empty: [] }), obs('new', { empty: [] }), 'old', 'new').removals,
    ).toEqual([]);
  });

  it('ignores expansion changes when the declared key remains', () => {
    expect(
      pair(
        obs('old', { selectable: ['dep:one'] }),
        obs('new', { selectable: ['dep:two', 'other/feature'] }),
        'old',
        'new',
      ).removals,
    ).toEqual([]);
  });

  it('uses explicit correspondence across package ID churn', () => {
    expect(
      pair(obs('old-id', { gone: [] }), obs('new-id', {}), 'old-id', 'new-id').removals[0]?.feature,
    ).toBe('gone');
  });

  it('keeps same named packages at different versions distinct through correspondence', () => {
    const result = compareCargoOptionalFeatureRemovals({
      base: {
        source: 'tool',
        trusted: true,
        metadata: {
          packages: [
            { id: 'lib08', features: { old_only: [] } },
            { id: 'lib09', features: { keep: [] } },
          ],
          workspace_members: ['lib08', 'lib09'],
        },
      },
      head: {
        source: 'tool',
        trusted: true,
        metadata: {
          packages: [
            { id: 'lib08h', features: {} },
            { id: 'lib09h', features: { keep: [] } },
          ],
          workspace_members: ['lib08h', 'lib09h'],
        },
      },
      correspondence: [
        { canonicalId: 'lib@0.8', basePackageId: 'lib08', headPackageId: 'lib08h' },
        { canonicalId: 'lib@0.9', basePackageId: 'lib09', headPackageId: 'lib09h' },
      ],
    });
    expect(result.removals.map((r) => [r.package, r.feature])).toEqual([['lib@0.8', 'old_only']]);
  });

  it('returns inconclusive for partial feature metadata', () => {
    const result = pair(obs('old', { lost: [] }), obs('new'), 'old', 'new');
    expect(result).toMatchObject({
      status: 'inconclusive',
      complete: false,
      evidenceLevel: null,
      removals: [],
      diagnostics: [{ code: 'missing_metadata', side: 'head', canonicalId: 'crate' }],
    });
  });

  it('returns inconclusive for ambiguous correspondence', () => {
    const result = compareCargoOptionalFeatureRemovals({
      base: obs('old', { lost: [] }),
      head: obs('new', {}),
      correspondence: [
        { canonicalId: 'crate', basePackageId: 'old', headPackageId: 'new' },
        { canonicalId: 'other', basePackageId: 'old' },
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.some((d) => d.code === 'ambiguous_correspondence')).toBe(true);
    expect(result.removals).toEqual([]);
  });
});
