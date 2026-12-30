import { describe, expect, it } from 'vitest';
import { diffRetryTaxonomy } from '../src/retry-taxonomy-delta.js';

const policySource = (revision: string, line = 4) => ({
  repository: 'repo',
  revision,
  path: 'src/policy.ts',
  line,
});
const taxonomySource = (revision: string, line = 8) => ({
  repository: 'repo',
  revision,
  path: 'src/errors.ts',
  line,
});
const policy = (revision: string, retryOn = ['TIMEOUT'], line = 4, id = 'http') => ({
  id,
  source: policySource(revision, line),
  maxAttempts: 3,
  backoff: { initialMs: 100, maxMs: 1000 },
  retryOn,
});
const classification = (
  revision: string,
  kind: 'retryable' | 'terminal' | 'unknown',
  line = 8,
) => ({
  source: taxonomySource(revision, line),
  error: 'TIMEOUT',
  kind,
});
const snapshot = (revision: string, policies: unknown[], classifications: unknown[]) => ({
  repository: 'repo',
  revision,
  complete: true,
  policies,
  classifications,
});
const diff = (before: unknown, after: unknown) => diffRetryTaxonomy({ before, after } as never);

describe('retry taxonomy delta', () => {
  it('attributes a retryable to terminal change to head policy and taxonomy sources', () => {
    const result = diff(
      snapshot('base', [policy('base')], [classification('base', 'retryable')]),
      snapshot('head', [policy('head', ['TIMEOUT'], 14)], [classification('head', 'terminal', 22)]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'reclassified-existing-error',
        policyId: 'http',
        error: 'TIMEOUT',
        sources: [policySource('head', 14), taxonomySource('head', 22)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('strips extra properties from head policy and classification source coordinates', () => {
    const headPolicy = {
      ...policy('head', ['TIMEOUT'], 14),
      source: { ...policySource('head', 14), snippet: 'sensitive source text' },
    };
    const headClassification = {
      ...classification('head', 'terminal', 22),
      source: { ...taxonomySource('head', 22), snippet: 'sensitive taxonomy text' },
    };
    const result = diff(
      snapshot('base', [policy('base')], [classification('base', 'retryable')]),
      snapshot('head', [headPolicy], [headClassification]),
    );

    expect(result.diagnostics[0]?.sources).toEqual([
      { repository: 'repo', revision: 'head', path: 'src/policy.ts', line: 14 },
      { repository: 'repo', revision: 'head', path: 'src/errors.ts', line: 22 },
    ]);
  });

  it('distinguishes an added retry entry and reports shared errors for each policy', () => {
    const result = diff(
      snapshot(
        'base',
        [policy('base', [], 4, 'first'), policy('base', [], 9, 'second')],
        [classification('base', 'retryable')],
      ),
      snapshot(
        'head',
        [policy('head', ['TIMEOUT'], 10, 'first'), policy('head', ['TIMEOUT'], 20, 'second')],
        [classification('head', 'terminal')],
      ),
    );
    expect(result.diagnostics.map((item) => [item.code, item.policyId])).toEqual([
      ['retry-list-changed', 'first'],
      ['retry-list-changed', 'second'],
    ]);
    expect(result.diagnostics.every((item) => item.sources[1]?.revision === 'head')).toBe(true);
  });

  it('reports terminal retries for a policy introduced at the head revision', () => {
    const result = diff(
      snapshot('base', [], []),
      snapshot(
        'head',
        [policy('head', ['TIMEOUT'], 14, 'payments')],
        [classification('head', 'terminal', 22)],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'retry-list-changed',
        policyId: 'payments',
        error: 'TIMEOUT',
        sources: [policySource('head', 14), taxonomySource('head', 22)],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for missing, unknown, conflicting, or mixed revision classifications', () => {
    const base = snapshot('base', [policy('base')], [classification('base', 'retryable')]);
    for (const classifications of [
      [],
      [classification('head', 'unknown')],
      [classification('head', 'retryable'), classification('head', 'terminal')],
    ]) {
      const result = diff(base, snapshot('head', [policy('head')], classifications));
      expect(result.diagnostics.map((item) => item.code)).toContain('inconclusive');
    }
  });

  it('does not report an unchanged terminal violation as newly introduced', () => {
    const result = diff(
      snapshot('base', [policy('base')], [classification('base', 'terminal')]),
      snapshot('head', [policy('head')], [classification('head', 'terminal')]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate policy IDs, mixed snapshot bindings, and unbounded inputs', () => {
    expect(() =>
      diff(
        snapshot('base', [policy('base')], [classification('base', 'retryable')]),
        snapshot('head', [policy('head'), policy('head')], [classification('head', 'terminal')]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        snapshot('base', [policy('base')], [classification('base', 'retryable')]),
        snapshot('head', [policy('base')], [classification('head', 'terminal')]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(snapshot('base', Array(1001).fill(policy('base')), []), snapshot('head', [], [])),
    ).toThrow('invalid normalized input');
  });

  it('requires complete distinct revision bindings and preserves inputs', () => {
    const before = snapshot('base', [policy('base')], [classification('base', 'retryable')]);
    const after = snapshot('head', [policy('head')], [classification('head', 'terminal')]);
    const copy = structuredClone({ before, after });
    expect(diff(before, after).diagnostics[0]?.evidenceLevel).toBe('static_tool');
    expect({ before, after }).toEqual(copy);
    expect(() => diff({ ...before, complete: false }, after)).toThrow('invalid normalized input');
    expect(() => diff(before, { ...after, revision: 'base' })).toThrow('invalid normalized input');
  });

  it('rejects an unknown retry list on either snapshot instead of treating it as empty', () => {
    const before = snapshot('base', [policy('base')], [classification('base', 'retryable')]);
    const after = snapshot('head', [policy('head')], [classification('head', 'terminal')]);
    const missingBefore = snapshot(
      'base',
      [{ ...policy('base'), retryOn: undefined }],
      [classification('base', 'retryable')],
    );
    const missingAfter = snapshot(
      'head',
      [{ ...policy('head'), retryOn: undefined }],
      [classification('head', 'terminal')],
    );

    expect(() => diff(missingBefore, after)).toThrow('invalid normalized input');
    expect(() => diff(before, missingAfter)).toThrow('invalid normalized input');
  });
});
