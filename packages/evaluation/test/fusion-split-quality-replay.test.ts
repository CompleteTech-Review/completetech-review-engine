import { describe, expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import {
  compareFusionSplitQualityReplay,
  type FusionSplitQualityReplay,
} from '../src/fusion-split-quality-replay.js';

const headSha = 'a'.repeat(40);
const finding = (id: string, agentId: string): Finding => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId,
  title: id,
  body: 'synthetic evidence',
  severity: 'high',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  status: 'open',
  headSha,
});

const input = (): FusionSplitQualityReplay => ({
  corpusRevision: 'synthetic-r1',
  cases: [
    {
      caseId: 'case-one',
      members: ['alpha', 'beta', 'gamma'],
      headSha,
      dedicated: {
        inputDigest: 'dedicated-digest-one',
        findings: [
          { findingId: 'finding-a', agentId: 'alpha' },
          { findingId: 'finding-b', agentId: 'beta' },
        ],
      },
      fused: {
        inputDigest: 'dedicated-digest-one',
        results: [
          { agentId: 'beta', status: 'success' },
          { agentId: 'alpha', status: 'success' },
          { agentId: 'gamma', status: 'success' },
        ],
        findings: [
          { owner: 'beta', finding: finding('finding-b', 'beta') },
          { owner: 'alpha', finding: finding('finding-a', 'alpha') },
        ],
      },
    },
  ],
});

describe('fusion split quality replay', () => {
  it('compares a clean split run and preserves successful members with no findings', () => {
    const result = compareFusionSplitQualityReplay(input(), 0);
    expect(result).toMatchObject({ status: 'complete', passed: true });
  });

  it('reports reassigned findings and rejects duplicate finding identities', () => {
    const replay = input();
    replay.cases[0]!.fused.findings[1]!.owner = 'beta';
    replay.cases[0]!.fused.findings[1]!.finding.agentId = 'beta';
    expect(compareFusionSplitQualityReplay(replay, 0)).toMatchObject({
      status: 'complete',
      passed: false,
      ownershipMatches: false,
    });

    const duplicate = input();
    duplicate.cases[0]!.fused.findings.push({
      owner: 'alpha',
      finding: finding('finding-a', 'alpha'),
    });
    expect(() => compareFusionSplitQualityReplay(duplicate, 0)).toThrow();
  });

  it('marks missing and failed members incomplete', () => {
    const missing = input();
    missing.cases[0]!.fused.results = missing.cases[0]!.fused.results.filter(
      ({ agentId }) => agentId !== 'gamma',
    );
    const failed = input();
    failed.cases[0]!.fused.results[2]!.status = 'failed';
    for (const replay of [missing, failed]) {
      expect(compareFusionSplitQualityReplay(replay, 0)).toMatchObject({
        status: 'incomplete',
        passed: false,
      });
    }
  });

  it('rejects independently recorded input digest mismatches', () => {
    const replay = input();
    replay.cases[0]!.fused.inputDigest = 'different-input';
    expect(compareFusionSplitQualityReplay(replay, 0)).toEqual({
      status: 'unavailable',
      reason: 'input-mismatch',
    });
  });

  it('is stable when cases and split member responses are reordered', () => {
    const replay = input();
    replay.cases[0]!.fused.results.reverse();
    replay.cases[0]!.fused.findings.reverse();
    expect(compareFusionSplitQualityReplay(replay, 0)).toMatchObject({
      status: 'complete',
      passed: true,
    });
  });

  it('uses the exact caller supplied inclusive tolerance boundary', () => {
    const replay = input();
    replay.cases[0]!.fused.findings.pop();
    expect(compareFusionSplitQualityReplay(replay, 0)).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
    });
    expect(compareFusionSplitQualityReplay(replay, 1)).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
    });
  });
});
