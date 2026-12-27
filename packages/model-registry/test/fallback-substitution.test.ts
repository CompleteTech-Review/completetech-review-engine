import { describe, expect, it } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import { decideFallbackSubstitution } from '../src/fallback-list.js';

const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const c = { modelId: '33333333-3333-3333-3333-333333333333', modelVersion: 1 };
const d = { modelId: '44444444-4444-4444-4444-444444444444', modelVersion: 1 };
const openai = registryProviderFingerprint('openai');
const anthropic = registryProviderFingerprint('anthropic');
const snapshot = [
  { reference: a, providerId: 'openai' as const, providerFingerprint: openai, available: true },
  { reference: b, providerId: 'openai' as const, providerFingerprint: openai, available: true },
  {
    reference: c,
    providerId: 'anthropic' as const,
    providerFingerprint: anthropic,
    available: false,
  },
  {
    reference: d,
    providerId: 'anthropic' as const,
    providerFingerprint: anthropic,
    available: true,
  },
];
const input = {
  approved: [b, c, d],
  snapshot,
  blockedProviders: [] as ('openai' | 'anthropic')[],
  blockedModels: [] as (typeof a)[],
  otherReviewerFingerprints: [openai],
};

describe('fallback substitution', () => {
  it('rejects aliases of another reviewer and unavailable models before choosing the first independent provider', () => {
    expect(decideFallbackSubstitution(input)).toEqual({
      outcome: 'substituted',
      selected: d,
      providerFingerprint: anthropic,
      rejected: [
        { reference: b, reason: 'not_independent' },
        { reference: c, reason: 'unavailable' },
      ],
    });
  });
  it('rechecks provider and model risk restrictions and preserves an explicit no-candidate outcome', () => {
    expect(
      decideFallbackSubstitution({ ...input, blockedProviders: ['anthropic'], blockedModels: [b] }),
    ).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: b, reason: 'model_blocked' },
        { reference: c, reason: 'provider_blocked' },
        { reference: d, reason: 'provider_blocked' },
      ],
    });
    expect(decideFallbackSubstitution({ ...input, approved: [] })).toEqual({
      outcome: 'no_candidate',
      rejected: [],
    });
  });
  it('never chooses an unapproved or missing model and respects approval order', () => {
    expect(
      decideFallbackSubstitution({ ...input, approved: [a, d], snapshot: snapshot.slice(1) }),
    ).toEqual({
      outcome: 'substituted',
      selected: d,
      providerFingerprint: anthropic,
      rejected: [{ reference: a, reason: 'unavailable' }],
    });
    expect(decideFallbackSubstitution({ ...input, approved: [d, b] })).toMatchObject({
      outcome: 'substituted',
      selected: d,
    });
  });
  it('rejects ambiguous and malformed trusted data rather than allowing it', () => {
    expect(() =>
      decideFallbackSubstitution({ ...input, snapshot: [...snapshot, snapshot[0]!] }),
    ).toThrow();
    expect(() => decideFallbackSubstitution({ ...input, approved: [b, b] })).toThrow();
    expect(() =>
      decideFallbackSubstitution({
        ...input,
        snapshot: [{ ...snapshot[0]!, providerFingerprint: anthropic }],
      }),
    ).toThrow();
    expect(() =>
      decideFallbackSubstitution({ ...input, otherReviewerFingerprints: [''] }),
    ).toThrow();
    expect(() =>
      decideFallbackSubstitution({
        ...input,
        snapshot: [{ ...snapshot[0]!, available: undefined }],
      } as never),
    ).toThrow();
  });
  it('snapshots each approved version once before matching it against blocked models', () => {
    let reads = 0;
    const approved = {
      modelId: d.modelId,
      get modelVersion() {
        return ++reads;
      },
    };
    expect(
      decideFallbackSubstitution({ ...input, approved: [approved], blockedModels: [d] }),
    ).toEqual({
      outcome: 'no_candidate',
      rejected: [{ reference: d, reason: 'model_blocked' }],
    });
    expect(reads).toBe(1);
  });
  it('returns detached results and leaves inputs untouched', () => {
    const approved = [{ ...d }];
    const result = decideFallbackSubstitution({ ...input, approved });
    approved[0]!.modelVersion = 2;
    expect(result.outcome === 'substituted' && result.selected).toEqual(d);
    expect(snapshot[3]!.reference).toEqual(d);
  });
  it('rejects non-string provider IDs in snapshots', () => {
    expect(() =>
      decideFallbackSubstitution({
        ...input,
        snapshot: [...snapshot.slice(0, 3), { ...snapshot[3]!, providerId: ['anthropic'] }],
        blockedProviders: ['anthropic'],
      } as never),
    ).toThrow();
  });
  it('rejects non-string blocked provider IDs', () => {
    expect(() =>
      decideFallbackSubstitution({ ...input, blockedProviders: [['anthropic']] } as never),
    ).toThrow();
  });
  it('rejects sparse blocked model lists', () => {
    expect(() => decideFallbackSubstitution({ ...input, blockedModels: new Array(1) })).toThrow();
  });
});
