import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assessSignalWatchEvidence,
  assessSignalWatchEvidenceForTenant,
} from '../src/signal-watch-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'one', headSha: scope.headSha, evidenceLevel: 'static_tool' };
const evidence = {
  ...scope,
  findingId: 'one',
  tool: 'telemetry-integration-tests',
  tier: 1,
  origin: 'action',
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'artifact-1',
};
const input = { scope, finding, complete: true, evidence: [evidence] };
const tenantId = 'tenant-1';
const tenantObservation = { ...evidence, tenantId };
const tenantInput = {
  tenantId,
  scope,
  finding,
  complete: true,
  observations: [tenantObservation],
};

describe('SignalWatch CI evidence', () => {
  it('promotes only matching reproduced evidence and returns its references', () => {
    expect(assessSignalWatchEvidence(input)).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['artifact-1'],
    });
    for (const change of [
      { findingId: 'other' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ]) {
      expect(
        assessSignalWatchEvidence({ ...input, evidence: [{ ...evidence, ...change }] }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
  });
  it('keeps distinct finding identities distinct and follows the manifest tool tiers', () => {
    expect(
      assessSignalWatchEvidence({ ...input, finding: { ...finding, id: 'one ' } }).evidenceLevel,
    ).toBe('static_tool');
    const manifest = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-signal-watch.v1.json', import.meta.url),
        'utf8',
      ),
    ) as { evidenceByTier: Record<string, string[]> };
    for (const tool of [
      'telemetry-integration-tests',
      'grafana-comparison',
      'prometheus-comparison',
    ]) {
      expect(manifest.evidenceByTier['1']).toContain(tool);
      expect(() =>
        assessSignalWatchEvidence({ ...input, evidence: [{ ...evidence, tool }] }),
      ).not.toThrow();
    }
    expect(manifest.evidenceByTier['2']).toEqual([]);
  });
  it('accepts verified runtime comparisons from alerts and check runs', () => {
    for (const origin of ['alert', 'check-run']) {
      for (const tool of ['grafana-comparison', 'prometheus-comparison']) {
        expect(
          assessSignalWatchEvidence({
            ...input,
            evidence: [
              { ...evidence, origin, tool, source: 'runtime', evidenceLevel: 'runtime_verified' },
            ],
          }).evidenceLevel,
        ).toBe('runtime_verified');
      }
    }
  });
  it('checks tenant identity for Grafana and Prometheus comparisons before projection', () => {
    for (const tool of ['grafana-comparison', 'prometheus-comparison']) {
      const shared = { ...tenantObservation, tool };
      expect(
        assessSignalWatchEvidenceForTenant({
          ...tenantInput,
          observations: [shared],
        }).evidenceLevel,
      ).toBe('test_reproduced');
      expect(() =>
        assessSignalWatchEvidenceForTenant({
          ...tenantInput,
          observations: [shared, { ...shared, tenantId: 'tenant-2' }],
        }),
      ).toThrow(/tenant mismatch/);
    }
  });
  it('preserves runtime matches and limits incomplete nonmatch claims to collected records', () => {
    const runtime = {
      ...tenantObservation,
      tool: 'prometheus-comparison',
      source: 'runtime',
      evidenceLevel: 'runtime_verified',
    };
    expect(
      assessSignalWatchEvidenceForTenant({ ...tenantInput, observations: [runtime] }).evidenceLevel,
    ).toBe('runtime_verified');

    const unrelated = { ...tenantObservation, findingId: 'other' };
    const result = assessSignalWatchEvidenceForTenant({
      ...tenantInput,
      complete: false,
      observations: [unrelated],
    });
    expect(result.card).toContain('available records');
    expect(result.card).toContain('incomplete');
    expect(result.summary).toBe(result.card);
    expect(result.card).not.toContain('none reproduces');
  });
  it('rejects mismatched scope, head, tier, source and level', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 2 },
      { tool: 'unknown' },
      { evidenceLevel: 'runtime_verified' },
      { source: 'runtime' },
      { origin: 'unknown' },
      { evidenceRef: '' },
    ]) {
      expect(() =>
        assessSignalWatchEvidence({ ...input, evidence: [{ ...evidence, ...change }] }),
      ).toThrow();
    }
    expect(() =>
      assessSignalWatchEvidence({ ...input, finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
    expect(() =>
      assessSignalWatchEvidence({
        ...input,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
      }),
    ).toThrow();
  });
  it('distinguishes absent, incomplete and unrelated CI evidence in both outputs', () => {
    for (const [complete, records, text] of [
      [true, [], 'No CI evidence'],
      [false, [], 'unknown'],
      [true, [{ ...evidence, findingId: 'other' }], 'none reproduces'],
    ] as const) {
      const result = assessSignalWatchEvidence({ ...input, complete, evidence: records });
      expect(result.card).toContain(text);
      expect(result.summary).toContain(text);
    }
  });
});
