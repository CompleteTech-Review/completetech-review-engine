import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, resolvePolicy } from '../src/index.js';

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
});
