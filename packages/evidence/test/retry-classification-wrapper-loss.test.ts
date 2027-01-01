import { describe, expect, it } from 'vitest';
import {
  compareRetryClassificationWrapperLoss as compare,
  type RetryWrapperSnapshot,
} from '../src/retry-classification-wrapper-loss.js';

const source = (revision: string, line: number) => ({
  repository: 'repo',
  revision,
  path: 'src/errors.ts',
  line,
});
const leaf = (error: string) => ({ operation: 'read', layer: 'driver', error });
const edge = (
  revision: string,
  fromLayer: string,
  fromError: string,
  toLayer: string,
  toError: string,
  line: number,
) => ({
  operation: 'read',
  fromLayer,
  fromError,
  toLayer,
  toError,
  unconditional: true,
  source: source(revision, line),
});
const snapshot = (revision: string, exposed: string): RetryWrapperSnapshot => ({
  repository: 'repo',
  revision,
  complete: true,
  policies: [
    {
      operation: 'read',
      layer: 'api',
      id: 'network',
      retryOn: ['Transient', 'Busy'],
      source: source(revision, 1),
    },
  ],
  leaves: [leaf('Timeout')],
  translations: [
    edge(revision, 'driver', 'Timeout', 'client', 'Offline', 10),
    edge(revision, 'client', 'Offline', 'api', exposed, 20),
  ],
  classifications: [
    {
      operation: 'read',
      layer: 'api',
      error: 'Transient',
      kind: 'retryable',
      source: source(revision, 30),
    },
    {
      operation: 'read',
      layer: 'api',
      error: 'Denied',
      kind: 'terminal',
      source: source(revision, 31),
    },
    {
      operation: 'read',
      layer: 'api',
      error: 'Busy',
      kind: 'retryable',
      source: source(revision, 32),
    },
  ],
});
const before = snapshot('base', 'Transient');
const after = snapshot('head', 'Denied');

describe('retry classification loss through wrappers', () => {
  it('attributes each converging leaf to the first changed head mapping, ignoring line movement', () => {
    function converging(s: RetryWrapperSnapshot) {
      const second = edge(s.revision, 'driver', 'Reset', 'client', 'Offline', 11);
      return {
        ...s,
        leaves: [...s.leaves, leaf('Reset')],
        translations: [second, ...s.translations].reverse(),
      };
    }
    const base = converging(before);
    const head = converging(after);
    const input = {
      before: base,
      after: {
        ...head,
        translations: head.translations.map((t) => ({
          ...t,
          source: { ...source('head', t.source!.line + 100), snippet: 'private text' },
        })),
        classifications: head.classifications.map((c) => ({
          ...c,
          source: { ...c.source!, snippet: 'private text' },
        })),
        policies: [{ ...head.policies[0]!, retryOn: ['Busy', 'Transient', 'Busy'] }],
      },
    };
    const copy = structuredClone(input);
    const result = compare(input);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual(
      ['Reset', 'Timeout'].map((error) => ({
        code: 'retry-lost-after-wrapping',
        operation: 'read',
        policyId: 'network',
        leafLayer: 'driver',
        leafError: error,
        before: { error: 'Transient', kind: 'retryable', source: source('base', 30) },
        after: { error: 'Denied', kind: 'terminal', source: source('head', 31) },
        firstChangedMapping: source('head', 120),
        evidenceLevel: 'static_tool',
      })),
    );
    expect(
      compare({ before, after: { ...after, translations: [...after.translations].reverse() } }),
    ).toEqual(compare({ before, after }));
    expect(input).toEqual(copy);
  });

  it('locates an earlier divergence even when several mappings and the chain length change', () => {
    const translations = [
      edge('head', 'client', 'Refused', 'api', 'Denied', 5),
      edge('head', 'transport', 'Offline', 'client', 'Refused', 12),
      edge('head', 'driver', 'Timeout', 'transport', 'Offline', 90),
    ];
    expect(compare({ before, after: { ...after, translations } }).diagnostics).toMatchObject([
      { code: 'retry-lost-after-wrapping', firstChangedMapping: source('head', 90) },
    ]);
  });

  it('attributes a removed final mapping to its base source when the new endpoint is classified', () => {
    const prefix = edge('base', 'driver', 'Timeout', 'api', 'Denied', 8);
    const base = {
      ...before,
      translations: [prefix, edge('base', 'api', 'Denied', 'api', 'Transient', 9)],
    };
    const head = { ...after, translations: [{ ...prefix, source: source('head', 80) }] };
    expect(compare({ before: base, after: head }).diagnostics).toMatchObject([
      { code: 'retry-lost-after-wrapping', firstChangedMapping: source('base', 9) },
    ]);
  });

  it('chooses stable coordinates for equivalent records independent of inventory order', () => {
    const head = {
      ...after,
      translations: [
        ...after.translations,
        { ...after.translations[1]!, source: source('head', 18) },
      ],
      classifications: [
        ...after.classifications,
        { ...after.classifications[1]!, source: source('head', 29) },
      ],
    };
    const result = compare({ before, after: head });
    expect(result.diagnostics).toMatchObject([
      { firstChangedMapping: source('head', 18), after: { source: source('head', 29) } },
    ]);
    expect(
      compare({
        before,
        after: {
          ...head,
          translations: [...head.translations].reverse(),
          classifications: [...head.classifications].reverse(),
        },
      }),
    ).toEqual(result);
  });

  it('traces the full bounded chain without recursion or guessing from intermediate names', () => {
    const chain = Array.from({ length: 999 }, (_, i) =>
      edge(
        'head',
        i ? 'layer' + i : 'driver',
        i ? 'Busy' : 'Timeout',
        'layer' + (i + 1),
        'Busy',
        i + 1,
      ),
    );
    const translations = [...chain, edge('head', 'layer999', 'Busy', 'api', 'Denied', 1000)];
    expect(compare({ before, after: { ...after, translations } }).diagnostics).toMatchObject([
      { code: 'retry-lost-after-wrapping', firstChangedMapping: source('head', 1) },
    ]);
  });

  it('ignores gains, renamed retryable errors, unchanged paths and unmatched leaves', () => {
    expect(compare({ before: after, after: before }).diagnostics).toEqual([]);
    for (const head of [
      snapshot('head', 'Transient'),
      snapshot('head', 'Busy'),
      { ...after, leaves: [] },
    ])
      expect(compare({ before, after: head }).diagnostics).toEqual([]);
  });

  it('requires the same policy and retry set, a listed base error and an unlisted terminal head error', () => {
    const policy = (s: RetryWrapperSnapshot, retryOn: string[], id = 'network') => ({
      ...s,
      policies: [{ ...s.policies[0]!, id, retryOn }],
    });
    expect(compare({ before, after: policy(after, ['Transient']) }).diagnostics).toEqual([]);
    expect(
      compare({ before, after: policy(after, ['Transient', 'Busy'], 'other') }).diagnostics,
    ).toEqual([]);
    for (const list of [[], ['Transient', 'Denied']]) {
      expect(
        compare({ before: policy(before, list), after: policy(after, list) }).diagnostics,
      ).toEqual([]);
    }
  });

  it('isolates operations and layers even with identical names, policies and opposite changes', () => {
    function combined(s: RetryWrapperSnapshot, exposed: string) {
      const other = snapshot(s.revision, exposed);
      const write = <T>(record: T) => ({ ...record, operation: 'write' });
      return {
        ...s,
        policies: [...other.policies.map(write), ...s.policies],
        leaves: [...other.leaves.map(write), ...s.leaves],
        translations: [
          ...other.translations.map(write),
          ...s.translations,
          edge(s.revision, 'unused', 'Offline', 'api', 'Busy', 80),
        ],
        classifications: [
          ...other.classifications.map(write),
          ...s.classifications,
          { ...s.classifications[1]!, layer: 'unused', kind: 'retryable' as const },
        ],
      };
    }
    expect(
      compare({ before: combined(before, 'Denied'), after: combined(after, 'Transient') })
        .diagnostics,
    ).toMatchObject([{ operation: 'read', code: 'retry-lost-after-wrapping' }]);
  });

  it('stops cycles on either side without suppressing a separate loss', () => {
    const cycle = (s: RetryWrapperSnapshot) => ({
      ...s,
      leaves: [...s.leaves, leaf('Reset')],
      translations: [
        ...s.translations,
        edge(s.revision, 'driver', 'Reset', 'client', 'Loop', 50),
        edge(s.revision, 'client', 'Loop', 'driver', 'Reset', 51),
      ],
    });
    const direct = (s: RetryWrapperSnapshot, exposed: string) => ({
      ...s,
      leaves: [...s.leaves, leaf('Reset')],
      translations: [...s.translations, edge(s.revision, 'driver', 'Reset', 'api', exposed, 60)],
    });
    for (const input of [
      { before: cycle(before), after: direct(after, 'Denied') },
      { before: direct(before, 'Transient'), after: cycle(after) },
    ])
      expect(compare(input).diagnostics).toMatchObject([
        { leafError: 'Reset', code: 'cyclic-mapping' },
        { leafError: 'Timeout', code: 'retry-lost-after-wrapping' },
      ]);
  });

  it('keeps missing, unknown, conflicting or unattributed external classes inconclusive', () => {
    for (const s of [before, after]) {
      const c = s.classifications[s === before ? 0 : 1]!;
      const { source: _source, ...withoutSource } = c;
      for (const classifications of [
        [],
        [withoutSource],
        [{ ...c, kind: 'unknown' as const }],
        [c, { ...c, kind: c.kind === 'terminal' ? ('retryable' as const) : ('terminal' as const) }],
      ]) {
        const changed = { ...s, classifications };
        expect(
          compare(s === before ? { before: changed, after } : { before, after: changed })
            .diagnostics,
        ).toMatchObject([{ code: 'inconclusive', evidenceLevel: 'static_tool' }]);
      }
    }
  });

  it('requires attributed policies on both sides', () => {
    for (const s of [before, after]) {
      const { source: _source, ...policy } = s.policies[0]!;
      const changed = { ...s, policies: [policy] };
      expect(
        compare(s === before ? { before: changed, after } : { before, after: changed }).diagnostics,
      ).toMatchObject([{ code: 'inconclusive' }]);
    }
  });

  it('never guesses across gaps, conditional edges, ambiguous destinations or missing sources', () => {
    const [first, last] = after.translations;
    const { source: _source, ...withoutSource } = first!;
    for (const translations of [
      [first!],
      [withoutSource, last!],
      [{ ...first!, unconditional: false }, last!],
      [...after.translations, { ...last!, toError: 'Busy' }],
    ])
      expect(compare({ before, after: { ...after, translations } }).diagnostics).toMatchObject([
        { code: 'inconclusive' },
      ]);
  });

  it('rejects malformed, incomplete, unbound and oversized records without echoing input', () => {
    const t = after.translations[0]!;
    const p = after.policies[0]!;
    for (const bad of [
      null,
      { ...after, complete: false },
      before,
      { ...after, repository: 'elsewhere' },
      { ...after, policies: [p, p] },
      { ...after, policies: [{ ...p, retryOn: undefined }] },
      { ...after, leaves: [leaf('Timeout: exception text')] },
      { ...after, leaves: [leaf('x'.repeat(129))] },
      { ...after, leaves: [...after.leaves, ...after.leaves] },
      { ...after, translations: before.translations },
      { ...after, policies: before.policies },
      { ...after, classifications: before.classifications },
      { ...after, translations: [{ ...t, source: { ...t.source, path: '../private' } }] },
      { ...after, classifications: [{ ...after.classifications[0], kind: 'fatal' }] },
      { ...after, translations: Array(1001).fill(t) },
      { ...after, policies: [p, { ...p, operation: 'write', retryOn: Array(999).fill('Busy') }] },
    ])
      expect(() => compare({ before, after: bad as RetryWrapperSnapshot })).toThrow(
        /^invalid normalized input$/,
      );
  });
});
