import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessDataGuardEvidence } from '../src/data-guard-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  findingId: finding.id,
  tool: 'pgtap' as const,
  tier: 1 as const,
  outcome: 'reproduced' as const,
  source: 'test' as const,
  evidenceLevel: 'test_reproduced' as const,
  evidenceRef: 'artifact-1',
};

describe('DataGuard CI evidence assessment', () => {
  it('rejects blank finding and report IDs without normalizing opaque IDs', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      for (const [findingId, reportId] of [
        [blank, blank],
        [blank, 'valid'],
        ['valid', blank],
      ]) {
        expect(() =>
          assessDataGuardEvidence({
            scope,
            finding: { ...finding, id: findingId },
            complete: true,
            evidence: [{ ...evidence, findingId: reportId }],
          }),
        ).toThrow();
      }
    }
    for (const [findingId, reportId] of [
      [' id', 'id'],
      ['id', 'id '],
      [' id', 'id '],
    ]) {
      expect(
        assessDataGuardEvidence({
          scope,
          finding: { ...finding, id: findingId },
          complete: true,
          evidence: [{ ...evidence, findingId: reportId }],
        }),
      ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
    }
    expect(
      assessDataGuardEvidence({
        scope,
        finding: { ...finding, id: ' id ' },
        complete: true,
        evidence: [{ ...evidence, findingId: ' id ' }],
      }),
    ).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['artifact-1'] });
  });
  it('raises only the matching finding and preserves evidence references', () => {
    expect(
      assessDataGuardEvidence({ scope, finding, complete: true, evidence: [evidence] }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['artifact-1'],
    });
    expect(
      assessDataGuardEvidence({
        scope,
        finding,
        complete: true,
        evidence: [{ ...evidence, findingId: 'other' }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });
  it('keeps finding IDs distinct when they differ only in whitespace', () => {
    for (const [findingId, reportId] of [
      ['finding-1 ', 'finding-1'],
      ['finding-1', 'finding-1 '],
    ]) {
      const result = assessDataGuardEvidence({
        scope,
        finding: { ...finding, id: findingId },
        complete: true,
        evidence: [{ ...evidence, findingId: reportId }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });
  it('accepts EXPLAIN plan tests at test level and requires a runtime source for runtime level', () => {
    const planTest = { ...evidence, tool: 'explain' as const };
    expect(
      assessDataGuardEvidence({ scope, finding, complete: true, evidence: [planTest] })
        .evidenceLevel,
    ).toBe('test_reproduced');
    for (const invalid of [
      { ...planTest, evidenceLevel: 'runtime_verified' },
      { ...planTest, source: 'runtime' },
      { ...evidence, source: 'runtime', evidenceLevel: 'runtime_verified' },
    ]) {
      expect(() =>
        assessDataGuardEvidence({ scope, finding, complete: true, evidence: [invalid] }),
      ).toThrow();
    }
  });
  it('accepts only the tool and tier pairs declared in the DataGuard manifest', () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL('../../../schemas/specialists/agent-data-guard.v1.json', import.meta.url),
        'utf8',
      ),
    ) as { evidenceByTier: Record<string, string[]> };
    for (const tool of ['temporary-database-migration', 'explain', 'pgtap']) {
      expect(manifest.evidenceByTier['1']).toContain(tool);
      expect(manifest.evidenceByTier['2']).not.toContain(tool);
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, tool }],
        }),
      ).not.toThrow();
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, tool, tier: 2 }],
        }),
      ).toThrow();
    }
  });
  it('supports verified runtime evidence and ignores a passing or inconclusive result', () => {
    const runtime = {
      ...evidence,
      tool: 'explain' as const,
      source: 'runtime' as const,
      evidenceLevel: 'runtime_verified' as const,
    };
    expect(
      assessDataGuardEvidence({ scope, finding, complete: true, evidence: [runtime] })
        .evidenceLevel,
    ).toBe('runtime_verified');
    for (const outcome of ['passed', 'inconclusive'] as const) {
      expect(
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...runtime, outcome }],
        }).evidenceLevel,
      ).toBe('static_tool');
    }
  });
  it('distinguishes an empty complete snapshot from an incomplete one in card and summary', () => {
    const empty = assessDataGuardEvidence({ scope, finding, complete: true, evidence: [] });
    expect(empty.card).toContain('No CI evidence');
    expect(empty.summary).toContain('No CI evidence');
    const partial = assessDataGuardEvidence({ scope, finding, complete: false, evidence: [] });
    expect(partial.card).toContain('unknown');
    expect(partial.summary).toContain('unknown');
  });
  it('describes received evidence while marking incomplete snapshots in both outputs', () => {
    for (const [reports, expected] of [
      [[evidence], 'Matching CI evidence supports this finding.'],
      [
        [{ ...evidence, findingId: 'other' }],
        'CI evidence is available, but none reproduces this finding.',
      ],
      [[], 'CI evidence availability is unknown.'],
    ] as const) {
      const result = assessDataGuardEvidence({
        scope,
        finding,
        complete: false,
        evidence: reports,
      });
      for (const message of [result.card, result.summary]) {
        expect(message).toContain(expected);
        expect(message).toContain('snapshot is incomplete');
      }
    }
  });
  it('rejects mismatched scopes, head, malformed levels, and already elevated baselines', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { evidenceLevel: 'runtime_verified' },
      { evidenceRef: '' },
    ]) {
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, ...change }],
        }),
      ).toThrow();
    }
    expect(() =>
      assessDataGuardEvidence({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        complete: true,
        evidence: [],
      }),
    ).toThrow();
    expect(() =>
      assessDataGuardEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        complete: true,
        evidence: [],
      }),
    ).toThrow();
  });
  it('rejects blank evidence references and keeps opaque references exact across declared tools', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, evidenceRef: blank }],
        }),
      ).toThrow();
    }
    for (const tool of ['temporary-database-migration', 'explain', 'pgtap'] as const) {
      const unpadded = { ...evidence, tool, evidenceRef: 'artifact-1' };
      const padded = { ...evidence, tool, evidenceRef: 'artifact-1 ' };
      expect(
        assessDataGuardEvidence({ scope, finding, complete: true, evidence: [unpadded, padded] }),
      ).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['artifact-1', 'artifact-1 '],
      });
      expect(
        assessDataGuardEvidence({ scope, finding, complete: true, evidence: [padded, unpadded] }),
      ).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['artifact-1', 'artifact-1 '],
      });
    }
    const exactDuplicate = { ...evidence, evidenceRef: ' artifact-1 ' };
    expect(
      assessDataGuardEvidence({
        scope,
        finding,
        complete: true,
        evidence: [exactDuplicate, exactDuplicate],
      }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [' artifact-1 '],
    });
    expect(
      assessDataGuardEvidence({
        scope,
        finding,
        complete: true,
        evidence: [
          { ...evidence, findingId: 'other', evidenceRef: ' other-ref ' },
          { ...evidence, outcome: 'passed', evidenceRef: ' passed-ref ' },
          { ...evidence, outcome: 'inconclusive', evidenceRef: ' inconclusive-ref ' },
        ],
      }),
    ).toMatchObject({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
    });
    const exactLimit = ` ${'a'.repeat(198)} `;
    expect(exactLimit).toHaveLength(200);
    expect(
      assessDataGuardEvidence({
        scope,
        finding,
        complete: true,
        evidence: [{ ...evidence, evidenceRef: exactLimit }],
      }),
    ).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: [exactLimit],
    });
    for (const overLimit of [` ${'a'.repeat(200)}`, `${'a'.repeat(200)} `]) {
      expect(overLimit).toHaveLength(201);
      expect(overLimit.trim()).toHaveLength(200);
      expect(() =>
        assessDataGuardEvidence({
          scope,
          finding,
          complete: true,
          evidence: [{ ...evidence, evidenceRef: overLimit }],
        }),
      ).toThrow();
    }
  });
});
