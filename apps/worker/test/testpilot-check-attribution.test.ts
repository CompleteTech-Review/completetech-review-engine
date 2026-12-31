import { describe, expect, it } from 'vitest';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';
import { attributeTestpilotChecks } from '../src/testpilot-check-attribution.js';

const head = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, repository: 'org/repo', head };
const changes = [{ path: 'src/a.ts', lines: [{ start: 1, end: 4 }] }];
const checks = {
  installationId: 1,
  repositoryId: 2,
  headSha: head,
  runs: [
    {
      id: 10,
      appId: 7,
      name: 'test',
      headSha: head,
      status: 'completed' as const,
      conclusion: 'success',
    },
    {
      id: 11,
      appId: 8,
      name: 'test',
      headSha: head,
      status: 'completed' as const,
      conclusion: 'failure',
    },
  ],
};
const report = (testId: string, format: 'lcov' | 'cobertura-xml', content: string) => ({
  binding: { repository: binding.repository, head },
  testId,
  attribution: 'per-test' as const,
  format,
  provenance: { toolName: 'coverage', toolVersion: '1', tier: 1 as const },
  bytes: Buffer.from(content),
});
const sources = (reports: ReturnType<typeof report>[]) => ({
  checks: async () => checks,
  coverage: async () => ({ binding, reports }),
});
const links = (items: { testId: string; checkRunId: number; appId: number }[]) => ({
  binding,
  links: items,
});
const files = (result: Awaited<ReturnType<typeof attributeTestpilotChecks>>) => {
  if (result.coverage.status !== 'available') throw Error('coverage unavailable');
  return result.coverage.files;
};

describe('TestPilot check attribution', () => {
  it('joins LCOV per-test ranges by explicit IDs, retaining overlaps and repeated display names', async () => {
    const evidence = await assembleTestpilotHeadEvidence(
      binding,
      changes,
      sources([
        report('unit:one', 'lcov', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record'),
        report('unit:two', 'lcov', 'SF:src/a.ts\nDA:2,1\nDA:3,1\nend_of_record'),
      ]),
    );
    const result = attributeTestpilotChecks(
      evidence,
      links([
        { testId: 'unit:one', checkRunId: 10, appId: 7 },
        { testId: 'unit:two', checkRunId: 11, appId: 8 },
      ]),
    );
    expect(files(result)[0]?.ranges).toEqual([
      {
        start: 1,
        end: 1,
        kind: 'covered',
        testIds: ['unit:one'],
        checks: [{ testId: 'unit:one', checkRunId: 10, appId: 7, conclusion: 'success' }],
      },
      {
        start: 2,
        end: 2,
        kind: 'covered',
        testIds: ['unit:one', 'unit:two'],
        checks: [
          { testId: 'unit:one', checkRunId: 10, appId: 7, conclusion: 'success' },
          { testId: 'unit:two', checkRunId: 11, appId: 8, conclusion: 'failure' },
        ],
      },
      {
        start: 3,
        end: 3,
        kind: 'covered',
        testIds: ['unit:two'],
        checks: [{ testId: 'unit:two', checkRunId: 11, appId: 8, conclusion: 'failure' }],
      },
      { start: 4, end: 4, kind: 'not_instrumented', testIds: [], checks: [] },
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('handles Cobertura, leaves unknown tests unlinked, and keeps conclusions separate from coverage', async () => {
    const evidence = await assembleTestpilotHeadEvidence(
      binding,
      changes,
      sources([
        report(
          'suite:cob',
          'cobertura-xml',
          '<?xml version="1.0"?><coverage><packages><package name="p"><classes><class filename="src/a.ts"><methods/><lines><line number="1" hits="1"/><line number="2" hits="1"/></lines></class></classes></package></packages></coverage>',
        ),
      ]),
    );
    const result = attributeTestpilotChecks(evidence, links([]));
    expect(files(result)[0]?.ranges[0]).toEqual({
      start: 1,
      end: 2,
      kind: 'covered',
      testIds: ['suite:cob'],
      checks: [],
    });
    if (result.checks.status !== 'available') throw Error('checks unavailable');
    expect(result.checks.runs.map((run) => run.conclusion)).toEqual(['success', 'failure']);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('omits every conflicting or wrong-app link while preserving coverage identities', async () => {
    const evidence = await assembleTestpilotHeadEvidence(
      binding,
      changes,
      sources([
        report('unit:conflict', 'lcov', 'SF:src/a.ts\nDA:1,1\nend_of_record'),
        report('unit:wrong-app', 'lcov', 'SF:src/a.ts\nDA:2,1\nend_of_record'),
      ]),
    );
    const result = attributeTestpilotChecks(
      evidence,
      links([
        { testId: 'unit:conflict', checkRunId: 10, appId: 7 },
        { testId: 'unit:conflict', checkRunId: 11, appId: 8 },
        { testId: 'unit:wrong-app', checkRunId: 10, appId: 8 },
      ]),
    );
    expect(files(result)[0]?.ranges.slice(0, 2)).toEqual([
      { start: 1, end: 1, kind: 'covered', testIds: ['unit:conflict'], checks: [] },
      { start: 2, end: 2, kind: 'covered', testIds: ['unit:wrong-app'], checks: [] },
    ]);
  });

  it('reports inventory unavailable without discarding coverage or inventing links', async () => {
    const evidence = await assembleTestpilotHeadEvidence(binding, changes, {
      checks: async () => {
        throw Error('offline');
      },
      coverage: async () => ({
        binding,
        reports: [report('unit:one', 'lcov', 'SF:src/a.ts\nDA:1,1\nend_of_record')],
      }),
    });
    const result = attributeTestpilotChecks(
      evidence,
      links([{ testId: 'unit:one', checkRunId: 10, appId: 7 }]),
    );
    expect(result.checkAttribution).toEqual({
      status: 'unavailable',
      reason: 'check_inventory_unavailable',
    });
    expect(files(result)[0]?.ranges[0]).toEqual({
      start: 1,
      end: 1,
      kind: 'covered',
      testIds: ['unit:one'],
      checks: [],
    });
  });

  it('rejects stale association scope and preserves model inferred baseline', async () => {
    const evidence = await assembleTestpilotHeadEvidence(
      binding,
      changes,
      sources([report('unit:one', 'lcov', 'SF:src/a.ts\nDA:1,1\nend_of_record')]),
    );
    const result = attributeTestpilotChecks(evidence, {
      ...links([{ testId: 'unit:one', checkRunId: 10, appId: 7 }]),
      binding: { ...binding, head: 'b'.repeat(40) },
    });
    expect(result.checkAttribution).toEqual({ status: 'unavailable', reason: 'binding_mismatch' });
    expect(files(result)[0]?.ranges[0]?.checks).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
