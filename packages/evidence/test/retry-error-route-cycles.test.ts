import { describe, expect, it } from 'vitest';
import {
  analyzeRetryErrorRouteCycles,
  type RetryErrorRoute,
} from '../src/retry-error-route-cycles.js';

const policy = { policyId: 'billing', sharedBound: 'not-established' as const };
const source = (line: number) => ({
  repository: 'repo',
  revision: 'abc123',
  path: 'src/retry.ts',
  line,
});
const route = (overrides: Partial<RetryErrorRoute> = {}): RetryErrorRoute => ({
  policyId: 'billing',
  handlerId: 'a',
  errorClass: 'network',
  classification: 'retryable',
  nextHandlerId: 'a',
  reclassifiesTo: 'network',
  counterBehavior: 'reset',
  source: source(1),
  ...overrides,
});

describe('normalized retry error route cycles', () => {
  it('finds a self-loop with deterministic source evidence', () => {
    const result = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [route()] });
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]).toMatchObject({
      policyId: 'billing',
      witness: ['a:network', 'a:network'],
      sources: [source(1)],
    });
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('finds a two-handler loop and is invariant to input order', () => {
    const a = route({
      handlerId: 'a',
      errorClass: 'one',
      nextHandlerId: 'b',
      reclassifiesTo: 'two',
      source: source(2),
    });
    const b = route({
      handlerId: 'b',
      errorClass: 'two',
      nextHandlerId: 'a',
      reclassifiesTo: 'one',
      source: source(3),
    });
    const forward = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [a, b] });
    const reversed = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [b, a] });
    expect(forward.cycles).toHaveLength(1);
    expect(forward.cycles).toEqual(reversed.cycles);
  });

  it('preserves each source when distinct routes have the same label', () => {
    const a = route({
      handlerId: 'a:b',
      errorClass: 'c',
      nextHandlerId: 'a',
      reclassifiesTo: 'b:c',
      source: source(10),
    });
    const b = route({
      handlerId: 'a',
      errorClass: 'b:c',
      nextHandlerId: 'a:b',
      reclassifiesTo: 'c',
      source: source(20),
    });
    const forward = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [a, b] });
    const reversed = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [b, a] });
    expect(forward.cycles).toEqual(reversed.cycles);
    expect(forward.cycles).toEqual([
      {
        policyId: 'billing',
        witness: ['a:b:c', 'a:b:c', 'a:b:c'],
        sources: [source(20), source(10)],
      },
    ]);
  });

  it('does not report a cycle again when a later route leads into it', () => {
    const a = route({
      handlerId: 'a',
      errorClass: 'one',
      nextHandlerId: 'b',
      reclassifiesTo: 'two',
      source: source(2),
    });
    const b = route({
      handlerId: 'b',
      errorClass: 'two',
      nextHandlerId: 'a',
      reclassifiesTo: 'one',
      source: source(3),
    });
    const leadIn = route({
      handlerId: 'c',
      errorClass: 'three',
      nextHandlerId: 'a',
      reclassifiesTo: 'one',
      source: source(4),
    });

    const result = analyzeRetryErrorRouteCycles({ policies: [policy], routes: [a, b, leadIn] });

    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.witness).toEqual(['a:one', 'b:two', 'a:one']);
  });

  it('does not repeat unknown shared-bound diagnostics for a lead-in route', () => {
    const a = route({
      handlerId: 'a',
      errorClass: 'one',
      nextHandlerId: 'b',
      reclassifiesTo: 'two',
    });
    const b = route({
      handlerId: 'b',
      errorClass: 'two',
      nextHandlerId: 'a',
      reclassifiesTo: 'one',
    });
    const leadIn = route({
      handlerId: 'c',
      errorClass: 'three',
      nextHandlerId: 'a',
      reclassifiesTo: 'one',
    });
    const result = analyzeRetryErrorRouteCycles({
      policies: [{ ...policy, sharedBound: 'unknown' }],
      routes: [a, b, leadIn],
    });

    expect(result.diagnostics.filter((d) => d.code === 'shared-bound-unknown')).toHaveLength(2);
    expect(result.diagnostics.map((d) => d.handlerId).sort()).toEqual(['a', 'b']);
  });

  it('does not connect unrelated policies that reuse error names', () => {
    const a = route({ policyId: 'one', handlerId: 'a', nextHandlerId: 'b' });
    const b = route({ policyId: 'two', handlerId: 'b', nextHandlerId: 'a' });
    expect(
      analyzeRetryErrorRouteCycles({
        policies: [
          { ...policy, policyId: 'one' },
          { ...policy, policyId: 'two' },
        ],
        routes: [a, b],
      }).cycles,
    ).toEqual([]);
  });

  it('does not report paths that exit, inherit the counter, or have a shared bound', () => {
    const exit = route({ nextHandlerId: null, reclassifiesTo: null });
    const inherited = route({ counterBehavior: 'inherit' });
    const bounded = analyzeRetryErrorRouteCycles({
      policies: [{ ...policy, sharedBound: 'established' }],
      routes: [route()],
    });
    const unresolvedBound = analyzeRetryErrorRouteCycles({
      policies: [{ ...policy, sharedBound: 'unknown' }],
      routes: [route()],
    });
    expect(analyzeRetryErrorRouteCycles({ policies: [policy], routes: [exit] }).cycles).toEqual([]);
    expect(
      analyzeRetryErrorRouteCycles({ policies: [policy], routes: [inherited] }).cycles,
    ).toEqual([]);
    expect(bounded.cycles).toEqual([]);
    expect(unresolvedBound.cycles).toEqual([]);
    expect(unresolvedBound.diagnostics.map((d) => d.code)).toContain('shared-bound-unknown');
  });

  it('distinguishes terminal classifications and uncertain links or classifications', () => {
    const terminal = route({
      classification: 'terminal',
      nextHandlerId: null,
      reclassifiesTo: null,
    });
    const incomplete: RetryErrorRoute = {
      policyId: 'billing',
      handlerId: 'b',
      errorClass: 'network',
      classification: 'unknown',
      counterBehavior: 'unknown',
      source: source(4),
    };
    const result = analyzeRetryErrorRouteCycles({
      policies: [policy],
      routes: [terminal, incomplete],
    });
    expect(result.cycles).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(['terminal', 'uncertain-link', 'unknown-classification']),
    );
  });
});
