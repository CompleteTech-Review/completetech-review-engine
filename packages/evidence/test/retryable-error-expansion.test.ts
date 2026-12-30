import { describe, expect, it } from 'vitest';
import {
  RETRYABLE_ERROR_EXPANSION_VERSION,
  compareRetryableErrorExpansion,
  type ErrorTaxonomySnapshot,
  type RetryableErrorPolicyRecord,
  type RetryableErrorPolicySnapshot,
} from '../src/retryable-error-expansion.js';

const taxonomy = (patch: Partial<ErrorTaxonomySnapshot> = {}): ErrorTaxonomySnapshot => ({
  taxonomyId: 'payments-errors',
  version: '2026-01',
  complete: true,
  entries: [
    { code: 'E_TIMEOUT', classification: 'transient' },
    { code: 'E_RATE_LIMIT', classification: 'transient' },
    { code: 'E_INVALID_CARD', classification: 'permanent' },
    { code: 'E_AUTH_DENIED', classification: 'permanent' },
    { code: 'E_MYSTERY', classification: 'unclassified' },
  ],
  ...patch,
});

const policy = (
  patch: Omit<Partial<RetryableErrorPolicyRecord>, 'retryOn'> & {
    revision?: string;
    path?: string;
    line?: number;
    retryOn?: readonly string[] | undefined;
  } = {},
): RetryableErrorPolicyRecord => {
  const {
    revision = 'head123',
    path = 'src/retry.ts',
    line = 12,
    source,
    retryOn = ['E_TIMEOUT'],
    ...rest
  } = patch;
  const repository = rest.repository ?? 'acme/payments';
  return {
    policyId: 'charge-retry',
    repository,
    source: source ?? { repository, revision, path, line },
    ...('retryOn' in patch && patch.retryOn === undefined ? {} : { retryOn }),
    ...rest,
  };
};

const snapshot = (
  patch: Partial<RetryableErrorPolicySnapshot> = {},
): RetryableErrorPolicySnapshot => ({
  complete: true,
  taxonomy: taxonomy(),
  policies: [policy()],
  ...patch,
});

describe('retryable error expansion', () => {
  it('detects a permanent error newly added to retryOn on an existing policy', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [
          policy({ revision: 'base123', path: 'src/old.ts', line: 4, retryOn: ['E_TIMEOUT'] }),
        ],
      }),
      after: snapshot({
        policies: [
          policy({
            revision: 'head123',
            path: 'src/new.ts',
            line: 20,
            retryOn: ['E_TIMEOUT', 'E_INVALID_CARD'],
          }),
        ],
      }),
    });

    expect(result).toEqual({
      validatorVersion: RETRYABLE_ERROR_EXPANSION_VERSION,
      evidenceLevel: 'static_tool',
      comparable: true,
      diagnostics: [
        {
          status: 'regression',
          policyId: 'charge-retry',
          repository: 'acme/payments',
          errorCode: 'E_INVALID_CARD',
          classification: 'permanent',
          taxonomyId: 'payments-errors',
          taxonomyVersion: '2026-01',
          beforeSource: {
            repository: 'acme/payments',
            revision: 'base123',
            path: 'src/old.ts',
            line: 4,
          },
          afterSource: {
            repository: 'acme/payments',
            revision: 'head123',
            path: 'src/new.ts',
            line: 20,
          },
          evidenceLevel: 'static_tool',
          validatorVersion: RETRYABLE_ERROR_EXPANSION_VERSION,
        },
      ],
    });
  });

  it('separates previously known permanent violations from new regressions', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT', 'E_INVALID_CARD'] })],
      }),
      after: snapshot({
        policies: [policy({ revision: 'head123', retryOn: ['E_TIMEOUT', 'E_INVALID_CARD'] })],
      }),
    });

    expect(result.comparable).toBe(true);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'preexisting-violation',
        errorCode: 'E_INVALID_CARD',
        classification: 'permanent',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('reports newly added transient codes separately and ignores unchanged transient codes', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT'] })],
      }),
      after: snapshot({
        policies: [policy({ revision: 'head123', retryOn: ['E_TIMEOUT', 'E_RATE_LIMIT'] })],
      }),
    });

    expect(result.comparable).toBe(true);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'transient-addition',
        errorCode: 'E_RATE_LIMIT',
        classification: 'transient',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('leaves unclassified and unknown error codes unresolved with static_tool attribution', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT'] })],
      }),
      after: snapshot({
        policies: [
          policy({
            revision: 'head123',
            retryOn: ['E_TIMEOUT', 'E_MYSTERY', 'E_NOT_IN_TAXONOMY'],
          }),
        ],
      }),
    });

    expect(result.comparable).toBe(true);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'unresolved',
        reason: 'unclassified-error',
        errorCode: 'E_MYSTERY',
        classification: 'unclassified',
        evidenceLevel: 'static_tool',
      }),
      expect.objectContaining({
        status: 'unresolved',
        reason: 'unclassified-error',
        errorCode: 'E_NOT_IN_TAXONOMY',
        classification: 'unclassified',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('does not attribute a regression when the taxonomy revision changes', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        taxonomy: taxonomy({ version: '2026-01' }),
        policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT'] })],
      }),
      after: snapshot({
        taxonomy: taxonomy({ version: '2026-02' }),
        policies: [policy({ revision: 'head123', retryOn: ['E_TIMEOUT', 'E_INVALID_CARD'] })],
      }),
    });

    expect(result.comparable).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'taxonomy-mismatch',
        errorCode: 'E_INVALID_CARD',
        classification: 'permanent',
        taxonomyId: 'payments-errors',
        taxonomyVersion: '2026-02',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('flags reclassified codes when the taxonomy revision changes even if retryOn is unchanged', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        taxonomy: taxonomy({
          version: '2026-01',
          entries: [{ code: 'E_CONFLICT', classification: 'transient' }],
        }),
        policies: [policy({ revision: 'base123', retryOn: ['E_CONFLICT'] })],
      }),
      after: snapshot({
        taxonomy: taxonomy({
          version: '2026-02',
          entries: [{ code: 'E_CONFLICT', classification: 'permanent' }],
        }),
        policies: [policy({ revision: 'head123', retryOn: ['E_CONFLICT'] })],
      }),
    });

    expect(result.comparable).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'taxonomy-mismatch',
        errorCode: 'E_CONFLICT',
        classification: 'permanent',
      }),
    ]);
  });

  it('deduplicates duplicate error codes in retryOn and rejects duplicate taxonomy or policy identities', () => {
    const deduped = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT', 'E_TIMEOUT'] })],
      }),
      after: snapshot({
        policies: [
          policy({
            revision: 'head123',
            retryOn: ['E_TIMEOUT', 'E_INVALID_CARD', 'E_INVALID_CARD'],
          }),
        ],
      }),
    });
    expect(deduped.diagnostics).toHaveLength(1);
    expect(deduped.diagnostics[0]?.errorCode).toBe('E_INVALID_CARD');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          taxonomy: taxonomy({
            entries: [
              { code: 'E_DUP', classification: 'permanent' },
              { code: 'E_DUP', classification: 'transient' },
            ],
          }),
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          policies: [policy({ revision: 'base123' }), policy({ revision: 'base123' })],
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');
  });

  it('treats missing retryOn, incomplete snapshots and incomplete taxonomies as inconclusive', () => {
    const missingBefore = compareRetryableErrorExpansion({
      before: snapshot({ policies: [policy({ revision: 'base123', retryOn: undefined })] }),
      after: snapshot({ policies: [policy({ revision: 'head123', retryOn: ['E_INVALID_CARD'] })] }),
    });
    expect(missingBefore.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'incomplete-policy-config',
        errorCode: 'E_INVALID_CARD',
      }),
    ]);

    const missingAfter = compareRetryableErrorExpansion({
      before: snapshot({ policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT'] })] }),
      after: snapshot({ policies: [policy({ revision: 'head123', retryOn: undefined })] }),
    });
    expect(missingAfter.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'incomplete-policy-config',
        errorCode: null,
        classification: 'unclassified',
      }),
    ]);

    const incompleteSnapshot = compareRetryableErrorExpansion({
      before: snapshot({ complete: false, policies: [policy({ revision: 'base123' })] }),
      after: snapshot({ policies: [policy({ revision: 'head123', retryOn: ['E_INVALID_CARD'] })] }),
    });
    expect(incompleteSnapshot.comparable).toBe(false);
    expect(incompleteSnapshot.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'incomplete-snapshot',
        errorCode: 'E_INVALID_CARD',
      }),
    ]);

    const incompleteTaxonomy = compareRetryableErrorExpansion({
      before: snapshot({
        taxonomy: taxonomy({ complete: false }),
        policies: [policy({ revision: 'base123' })],
      }),
      after: snapshot({
        taxonomy: taxonomy({ complete: false }),
        policies: [policy({ revision: 'head123', retryOn: ['E_INVALID_CARD'] })],
      }),
    });
    expect(incompleteTaxonomy.comparable).toBe(false);
    expect(incompleteTaxonomy.diagnostics).toEqual([
      expect.objectContaining({
        status: 'inconclusive',
        reason: 'incomplete-taxonomy',
        errorCode: 'E_INVALID_CARD',
      }),
    ]);
  });

  it('enforces exact repository/policy identity, case-sensitive error codes and existing-policy scope', () => {
    const result = compareRetryableErrorExpansion({
      before: snapshot({
        policies: [policy({ repository: 'acme/one', policyId: 'shared', revision: 'base123' })],
      }),
      after: snapshot({
        policies: [
          policy({
            repository: 'acme/two',
            policyId: 'shared',
            revision: 'head123',
            retryOn: ['E_INVALID_CARD'],
          }),
          policy({
            repository: 'acme/one',
            policyId: 'brand-new',
            revision: 'head123',
            retryOn: ['E_INVALID_CARD'],
          }),
        ],
      }),
    });
    expect(result.diagnostics).toEqual([]);

    const caseSensitive = compareRetryableErrorExpansion({
      before: snapshot({ policies: [policy({ revision: 'base123', retryOn: ['E_TIMEOUT'] })] }),
      after: snapshot({
        policies: [policy({ revision: 'head123', retryOn: ['E_TIMEOUT', 'e_invalid_card'] })],
      }),
    });
    expect(caseSensitive.diagnostics).toEqual([
      expect.objectContaining({
        status: 'unresolved',
        reason: 'unclassified-error',
        errorCode: 'e_invalid_card',
        classification: 'unclassified',
      }),
    ]);
  });

  it('rejects conflicting definitions under the same taxonomy version and malformed or excessive inputs', () => {
    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          taxonomy: taxonomy({ entries: [{ code: 'E_ONE', classification: 'transient' }] }),
        }),
        after: snapshot({
          taxonomy: taxonomy({ entries: [{ code: 'E_ONE', classification: 'permanent' }] }),
        }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          policies: [
            policy({
              repository: 'acme/one',
              source: { repository: 'acme/two', revision: 'base123', path: 'src/a.ts', line: 1 },
            }),
          ],
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          policies: [policy({ path: '../secret.ts' })],
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          policies: Array.from({ length: 1001 }, (_, i) => policy({ policyId: `p-${i}` })),
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          taxonomy: taxonomy({
            entries: Array.from({ length: 1001 }, (_, i) => ({
              code: `E_${i}`,
              classification: 'transient' as const,
            })),
          }),
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryableErrorExpansion({
        before: snapshot({
          policies: [
            policy({
              retryOn: Array.from({ length: 1001 }, (_, i) => `E_${i}`),
            }),
          ],
        }),
        after: snapshot(),
      }),
    ).toThrow('invalid normalized input');
  });

  it('produces deterministic sorted output without mutating inputs', () => {
    const before = snapshot({
      policies: [
        policy({ policyId: 'b-policy', revision: 'base123', retryOn: ['E_TIMEOUT'] }),
        policy({ policyId: 'a-policy', revision: 'base123', retryOn: ['E_TIMEOUT'] }),
      ],
    });
    const after = snapshot({
      policies: [
        policy({
          policyId: 'b-policy',
          revision: 'head123',
          retryOn: ['E_TIMEOUT', 'E_INVALID_CARD', 'E_AUTH_DENIED'],
        }),
        policy({
          policyId: 'a-policy',
          revision: 'head123',
          retryOn: ['E_TIMEOUT', 'E_INVALID_CARD'],
        }),
      ],
    });
    const beforeCopy = structuredClone(before);
    const afterCopy = structuredClone(after);

    const first = compareRetryableErrorExpansion({ before, after });
    const reversed = compareRetryableErrorExpansion({
      before: { ...before, policies: [...before.policies].reverse() },
      after: { ...after, policies: [...after.policies].reverse() },
    });

    expect(first).toEqual(reversed);
    expect(first.diagnostics.map((d) => `${d.policyId}:${d.errorCode}`)).toEqual([
      'a-policy:E_INVALID_CARD',
      'b-policy:E_AUTH_DENIED',
      'b-policy:E_INVALID_CARD',
    ]);
    expect(before).toEqual(beforeCopy);
    expect(after).toEqual(afterCopy);
  });
});
