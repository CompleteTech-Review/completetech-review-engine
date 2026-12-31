import { describe, expect, it } from 'vitest';
import {
  I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS,
  analyzeI18nextFallbackCycleImpact,
  type I18nextFallbackEdge,
  type I18nextResourceKey,
} from '../src/i18next-fallback-cycle-impact.js';

const key = (locale: string, namespace: string, path: string[]): I18nextResourceKey => ({
  locale,
  namespace,
  keyPath: path,
});

const edge = (from: I18nextResourceKey, targets: I18nextResourceKey[]): I18nextFallbackEdge => ({
  from,
  targets,
});

describe('offline i18next fallback cycle impact analysis', () => {
  it('attributes two upstream callers to one newly introduced cycle with deterministic witnesses', () => {
    const callerA = key('de-AT', 'common', ['greeting']);
    const callerB = key('de-CH', 'common', ['greeting']);
    const mid = key('de', 'common', ['greeting']);
    const enGb = key('en-GB', 'common', ['greeting']);
    const en = key('en', 'common', ['greeting']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [en],
        fallbackEdges: [
          edge(callerA, [mid]),
          edge(callerB, [mid]),
          edge(mid, [enGb]),
          edge(enGb, [en]),
        ],
        complete: true,
      },
      after: {
        resources: [],
        fallbackEdges: [
          edge(callerA, [mid]),
          edge(callerB, [mid]),
          edge(mid, [enGb]),
          edge(enGb, [en]),
          edge(en, [enGb]),
        ],
        complete: true,
      },
      requests: [callerB, callerA],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.uncertainty).toEqual([]);
    expect(result.counts).toEqual({
      totalRequests: 2,
      newlyAffected: 2,
      newlyMissing: 0,
      uncertain: 0,
      preExistingFailures: 0,
      repaired: 0,
      stillResolvable: 0,
    });
    expect(result.affected).toEqual([
      {
        request: callerA,
        previousResolution: en,
        witness: [callerA, mid, enGb, en, enGb],
        witnessTruncated: false,
        cycle: [en, enGb, en],
        cycleTruncated: false,
      },
      {
        request: callerB,
        previousResolution: en,
        witness: [callerB, mid, enGb, en, enGb],
        witnessTruncated: false,
        cycle: [en, enGb, en],
        cycleTruncated: false,
      },
    ]);
  });

  it('masks a downstream fallback cycle when a local value is available', () => {
    const fr = key('fr', 'common', ['title']);
    const en = key('en', 'common', ['title']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [fr, en],
        fallbackEdges: [edge(fr, [en])],
        complete: true,
      },
      after: {
        resources: [fr],
        fallbackEdges: [edge(fr, [en]), edge(en, [fr])],
        complete: true,
      },
      requests: [fr],
    });

    expect(result.status).toBe('checked');
    expect(result.affected).toEqual([]);
    expect(result.counts.stillResolvable).toBe(1);
    expect(result.counts.newlyAffected).toBe(0);
  });

  it('respects supplied ordering for a reachable alternative versus an earlier cycle', () => {
    const callerFirst = key('fr-CA', 'common', ['label']);
    const callerSecond = key('fr-BE', 'common', ['label']);
    const alt = key('en', 'fallback', ['label']);
    const cycA = key('fr', 'common', ['label']);
    const cycB = key('de', 'common', ['label']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [alt, cycA],
        fallbackEdges: [edge(callerFirst, [alt, cycA]), edge(callerSecond, [cycA, alt])],
        complete: true,
      },
      after: {
        resources: [alt],
        fallbackEdges: [
          edge(callerFirst, [alt, cycA]),
          edge(callerSecond, [cycA, alt]),
          edge(cycA, [cycB]),
          edge(cycB, [cycA]),
        ],
        complete: true,
      },
      requests: [callerFirst, callerSecond],
    });

    expect(result.status).toBe('checked');
    expect(result.counts.stillResolvable).toBe(1);
    expect(result.counts.newlyAffected).toBe(1);
    expect(result.affected).toEqual([
      {
        request: callerSecond,
        previousResolution: cycA,
        witness: [callerSecond, cycA, cycB, cycA],
        witnessTruncated: false,
        cycle: [cycB, cycA, cycB],
        cycleTruncated: false,
      },
    ]);
  });

  it('falls through a non-cyclic missing target to a later reachable alternative', () => {
    const caller = key('es-MX', 'common', ['cta']);
    const missing = key('es', 'common', ['cta']);
    const en = key('en', 'common', ['cta']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [en],
        fallbackEdges: [edge(caller, [missing, en])],
        complete: true,
      },
      after: {
        resources: [en],
        fallbackEdges: [edge(caller, [missing, en])],
        complete: true,
      },
      requests: [caller],
    });

    expect(result.status).toBe('checked');
    expect(result.affected).toEqual([]);
    expect(result.counts.stillResolvable).toBe(1);
  });

  it('isolates different keys even when they traverse the same locales and namespaces', () => {
    const frK1 = key('fr', 'common', ['k1']);
    const enK1 = key('en', 'common', ['k1']);
    const frK2 = key('fr', 'common', ['k2']);
    const enK2 = key('en', 'common', ['k2']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [enK1, enK2],
        fallbackEdges: [edge(frK1, [enK1]), edge(frK2, [enK2])],
        complete: true,
      },
      after: {
        resources: [enK2],
        fallbackEdges: [edge(frK1, [enK1]), edge(enK1, [frK1]), edge(frK2, [enK2])],
        complete: true,
      },
      requests: [frK1, frK2],
    });

    expect(result.affected.map((item) => item.request)).toEqual([frK1]);
    expect(result.counts.stillResolvable).toBe(1);
  });

  it('excludes pre-existing failures and counts repaired edges', () => {
    const broken = key('it', 'common', ['broken']);
    const brokenNext = key('es', 'common', ['broken']);
    const fixed = key('pt', 'common', ['fixed']);
    const fixedNext = key('en', 'common', ['fixed']);

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [],
        fallbackEdges: [
          edge(broken, [brokenNext]),
          edge(brokenNext, [broken]),
          edge(fixed, [fixedNext]),
          edge(fixedNext, [fixed]),
        ],
        complete: true,
      },
      after: {
        resources: [fixedNext],
        fallbackEdges: [
          edge(broken, [brokenNext]),
          edge(brokenNext, [broken]),
          edge(fixed, [fixedNext]),
        ],
        complete: true,
      },
      requests: [broken, fixed],
    });

    expect(result.status).toBe('checked');
    expect(result.affected).toEqual([]);
    expect(result.counts).toEqual({
      totalRequests: 2,
      newlyAffected: 0,
      newlyMissing: 0,
      uncertain: 0,
      preExistingFailures: 1,
      repaired: 1,
      stillResolvable: 0,
    });
  });

  it('keeps incomplete inventories uncertain without reporting definite cycle impact', () => {
    const fr = key('fr', 'common', ['hello']);
    const en = key('en', 'common', ['hello']);

    const incompleteAfter = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [en],
        fallbackEdges: [edge(fr, [en])],
        complete: true,
      },
      after: {
        resources: [],
        fallbackEdges: [edge(fr, [en]), edge(en, [fr])],
        complete: false,
      },
      requests: [fr],
    });

    expect(incompleteAfter.status).toBe('uncertain');
    expect(incompleteAfter.uncertainty).toEqual(['incomplete-after-inventory']);
    expect(incompleteAfter.affected).toEqual([]);
    expect(incompleteAfter.uncertainRequests).toEqual([fr]);

    const incompleteBefore = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [],
        fallbackEdges: [edge(fr, [en])],
        complete: false,
      },
      after: {
        resources: [],
        fallbackEdges: [edge(fr, [en]), edge(en, [fr])],
        complete: true,
      },
      requests: [fr],
    });

    expect(incompleteBefore.status).toBe('uncertain');
    expect(incompleteBefore.uncertainty).toEqual(['incomplete-before-inventory']);
    expect(incompleteBefore.affected).toEqual([]);
    expect(incompleteBefore.uncertainRequests).toEqual([fr]);
  });

  it('bounds long witnesses deterministically and flags truncation', () => {
    const count = I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxWitnessLength + 5;
    const nodes = Array.from({ length: count }, (_, i) => key('en', 'common', [`k${i}`]));
    const afterEdges = nodes.map((node, i) => edge(node, [nodes[(i + 1) % count]!]));

    const result = analyzeI18nextFallbackCycleImpact({
      before: {
        resources: [nodes[count - 1]!],
        fallbackEdges: nodes.slice(0, -1).map((node, i) => edge(node, [nodes[i + 1]!])),
        complete: true,
      },
      after: {
        resources: [],
        fallbackEdges: afterEdges,
        complete: true,
      },
      requests: [nodes[0]!],
    });

    expect(result.affected).toHaveLength(1);
    const affected = result.affected[0]!;
    expect(affected.witness).toHaveLength(I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxWitnessLength);
    expect(affected.witnessTruncated).toBe(true);
    expect(affected.cycle).toHaveLength(I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxWitnessLength);
    expect(affected.cycleTruncated).toBe(true);
  });

  it('rejects duplicate resources, duplicate edge sources, duplicate requests, and oversized inputs', () => {
    const a = key('en', 'common', ['a']);

    expect(() =>
      analyzeI18nextFallbackCycleImpact({
        before: { resources: [a, a], fallbackEdges: [], complete: true },
        after: { resources: [], fallbackEdges: [], complete: true },
        requests: [a],
      }),
    ).toThrow('invalid input');

    expect(() =>
      analyzeI18nextFallbackCycleImpact({
        before: { resources: [], fallbackEdges: [edge(a, []), edge(a, [])], complete: true },
        after: { resources: [], fallbackEdges: [], complete: true },
        requests: [a],
      }),
    ).toThrow('invalid input');

    expect(() =>
      analyzeI18nextFallbackCycleImpact({
        before: { resources: [], fallbackEdges: [], complete: true },
        after: { resources: [], fallbackEdges: [], complete: true },
        requests: [a, a],
      }),
    ).toThrow('invalid input');

    const tooMany = Array.from(
      { length: I18NEXT_FALLBACK_CYCLE_IMPACT_LIMITS.maxRequests + 1 },
      (_, i) => key('en', 'common', [`r${i}`]),
    );
    expect(() =>
      analyzeI18nextFallbackCycleImpact({
        before: { resources: [], fallbackEdges: [], complete: true },
        after: { resources: [], fallbackEdges: [], complete: true },
        requests: tooMany,
      }),
    ).toThrow('resource limit');
  });
});
