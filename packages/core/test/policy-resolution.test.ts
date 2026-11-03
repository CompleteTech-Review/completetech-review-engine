import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY,
  POLICY_SCOPE_ORDER,
  PolicyTighteningError,
  resolvePolicy,
  type PolicyDocument,
  type PolicyLayer,
  type PolicyScope,
} from '../src/index.js';

describe('policy resolution', () => {
  it('applies the six scopes in the documented order regardless of input order', () => {
    const resolved = resolvePolicy([
      { scope: 'request', version: 'req-1', values: { maxInlineComments: 3 } },
      { scope: 'platform', version: 'floor-1', values: { minimumSeverity: 'high' } },
      { scope: 'repository', version: 'repo-4', values: { requireVerifier: true } },
    ]);

    expect(resolved.layers.map((layer) => layer.scope)).toEqual([
      'platform',
      'repository',
      'request',
    ]);
    expect(resolved.values.minimumSeverity).toBe('high');
    expect(resolved.values.requireVerifier).toBe(true);
    expect(resolved.values.maxInlineComments).toBe(3);
    expect(resolved.provenance.minimumSeverity).toBe('platform');
    expect(resolved.provenance.requireVerifier).toBe('repository');
    expect(resolved.provenance.maxInlineComments).toBe('request');
  });

  it('uses the built-in defaults when no layers are supplied', () => {
    const resolved = resolvePolicy([]);
    expect(resolved.values).toEqual(DEFAULT_POLICY);
    expect(resolved.layers).toEqual([]);
    expect(resolved.provenance.minimumEvidenceLevel).toBe('default');
  });

  it('rejects two layers at the same scope', () => {
    expect(() =>
      resolvePolicy([
        { scope: 'repository', version: 'a', values: { maxInlineComments: 1 } },
        { scope: 'repository', version: 'b', values: { maxInlineComments: 2 } },
      ]),
    ).toThrow('duplicate policy scope');
  });

  it('tightens mandatory review, security, budget and provider constraints', () => {
    const resolved = resolvePolicy([
      {
        scope: 'platform',
        version: 'floor-1',
        values: { mandatoryAgents: ['security'], maxReviewUnits: 1000 },
      },
      {
        scope: 'repository',
        version: 'repo-2',
        values: {
          mandatoryAgents: ['security', 'data'],
          allowedProviders: ['anthropic', 'openai'],
          maxReviewUnits: 500,
          requireDataIsolation: true,
        },
      },
      {
        scope: 'request',
        version: 'req-3',
        values: { allowedProviders: ['anthropic'], maxReviewUnits: 250 },
      },
    ]);

    expect(resolved.values.mandatoryAgents).toEqual(['security', 'data']);
    expect(resolved.values.allowedProviders).toEqual(['anthropic']);
    expect(resolved.values.maxReviewUnits).toBe(250);
    expect(resolved.values.requireDataIsolation).toBe(true);
    expect(resolved.provenance.allowedProviders).toBe('request');
  });

  it.each([
    ['minimumEvidenceLevel', 'repository', { minimumEvidenceLevel: 'model_inferred' }],
    ['minimumSeverity', 'repository', { minimumSeverity: 'medium' }],
    ['minimumConfidence', 'repository', { minimumConfidence: 0.5 }],
    ['maxInlineComments', 'repository', { maxInlineComments: 20 }],
    ['requireVerifier', 'repository', { requireVerifier: false }],
    ['requireDataIsolation', 'repository', { requireDataIsolation: false }],
    ['mandatoryAgents', 'repository', { mandatoryAgents: [] }],
    ['allowedProviders', 'request', { allowedProviders: ['anthropic', 'other'] }],
    ['maxReviewUnits', 'request', { maxReviewUnits: null }],
  ] as const)('rejects a lower scope relaxing %s', (field, scope, values) => {
    const base: PolicyLayer = {
      scope: 'platform',
      version: 'floor-1',
      values: {
        minimumEvidenceLevel: 'static_tool',
        minimumSeverity: 'blocker',
        minimumConfidence: 0.9,
        maxInlineComments: 5,
        requireVerifier: true,
        requireDataIsolation: true,
        mandatoryAgents: ['security'],
        allowedProviders: ['anthropic'],
        maxReviewUnits: 100,
      },
    };

    expect(() =>
      resolvePolicy([
        base,
        {
          scope: scope as PolicyScope,
          version: 'lower-1',
          values: values as PolicyLayer['values'],
        },
      ]),
    ).toThrow(PolicyTighteningError);
    expect(() =>
      resolvePolicy([
        base,
        {
          scope: scope as PolicyScope,
          version: 'lower-1',
          values: values as PolicyLayer['values'],
        },
      ]),
    ).toThrow(`cannot relax ${field}`);
  });

  it('allows equal or stricter values at every scope', () => {
    const floor = {
      minimumEvidenceLevel: 'static_tool' as const,
      minimumSeverity: 'blocker' as const,
      minimumConfidence: 0.9,
      maxInlineComments: 5,
      requireVerifier: true,
      requireDataIsolation: true,
      mandatoryAgents: ['security'],
      allowedProviders: ['anthropic'],
      maxReviewUnits: 100,
    };
    const resolved = resolvePolicy([
      { scope: 'platform', version: 'floor-1', values: floor },
      { scope: 'request', version: 'req-1', values: floor },
    ]);

    expect(resolved.values).toEqual(floor);
    expect(resolved.provenance.maxInlineComments).toBe('request');
  });

  it('resolves seeded random tighten-only stacks uniformly', () => {
    let seed = 20261103;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    const severityOrder = ['info', 'low', 'medium', 'high', 'blocker'] as const;
    const evidenceOrder = [
      'model_inferred',
      'static_tool',
      'test_reproduced',
      'runtime_verified',
    ] as const;

    for (let iteration = 0; iteration < 100; iteration += 1) {
      let expected: PolicyDocument = { ...DEFAULT_POLICY };
      const layers: PolicyLayer[] = [];
      for (const scope of POLICY_SCOPE_ORDER) {
        if (random() < 0.5) {
          continue;
        }
        const values: Partial<PolicyDocument> = {};
        if (random() < 0.4) {
          const next = Math.floor(random() * (expected.maxInlineComments + 1));
          values.maxInlineComments = next;
          expected = { ...expected, maxInlineComments: next };
        }
        if (random() < 0.4) {
          const next = expected.minimumConfidence + random() * (1 - expected.minimumConfidence);
          values.minimumConfidence = next;
          expected = { ...expected, minimumConfidence: next };
        }
        if (random() < 0.4) {
          const next = pick(severityOrder.slice(severityOrder.indexOf(expected.minimumSeverity)));
          values.minimumSeverity = next;
          expected = { ...expected, minimumSeverity: next };
        }
        if (random() < 0.4) {
          const next = pick(
            evidenceOrder.slice(evidenceOrder.indexOf(expected.minimumEvidenceLevel)),
          );
          values.minimumEvidenceLevel = next;
          expected = { ...expected, minimumEvidenceLevel: next };
        }
        if (random() < 0.4) {
          const nextVerifier = expected.requireVerifier || random() < 0.5;
          values.requireVerifier = nextVerifier;
          expected = { ...expected, requireVerifier: nextVerifier };
        }
        if (random() < 0.4) {
          const nextIsolation = expected.requireDataIsolation || random() < 0.5;
          values.requireDataIsolation = nextIsolation;
          expected = { ...expected, requireDataIsolation: nextIsolation };
        }
        if (random() < 0.4) {
          const extra = pick(['security', 'data', 'docs']);
          const next = [...new Set([...expected.mandatoryAgents, extra])];
          values.mandatoryAgents = next;
          expected = { ...expected, mandatoryAgents: next };
        }
        if (random() < 0.4) {
          const pool = ['anthropic', 'openai', 'bedrock'];
          const next =
            expected.allowedProviders === null
              ? pool.filter(() => random() < 0.5)
              : expected.allowedProviders.filter(() => random() < 0.7);
          values.allowedProviders = next;
          expected = { ...expected, allowedProviders: next };
        }
        if (random() < 0.4) {
          const next =
            expected.maxReviewUnits === null
              ? 100 + Math.floor(random() * 900)
              : Math.floor(random() * expected.maxReviewUnits) + 1;
          values.maxReviewUnits = next;
          expected = { ...expected, maxReviewUnits: next };
        }
        layers.push({ scope, version: `${scope}-${iteration}`, values });
      }

      const resolved = resolvePolicy(layers);
      expect(resolved.values).toEqual(expected);
      expect(resolved.layers.map((layer) => layer.scope)).toEqual(
        layers.map((layer) => layer.scope),
      );
    }
  });

  it('rejects the retired tool_verified evidence level', () => {
    expect(() =>
      resolvePolicy([
        {
          scope: 'repository',
          version: 'legacy-1',
          values: { minimumEvidenceLevel: 'tool_verified' },
        } as never,
      ]),
    ).toThrow();
  });

  it('rejects a misspelled policy value instead of silently defaulting', () => {
    expect(() =>
      resolvePolicy([
        { scope: 'repository', version: 'typo-1', values: { minimumSeverty: 'high' } } as never,
      ]),
    ).toThrow();
  });
});
