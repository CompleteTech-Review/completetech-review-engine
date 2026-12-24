import { describe, expect, it } from 'vitest';
import { buildFindingFingerprintV2, computeAgentDecision, type Finding } from '../src/index.js';

describe('fingerprint selection across synthetic pushes', () => {
  it('collapses a moved identity while retaining a distinct identity', () => {
    const fingerprint = (anchor: string) =>
      buildFindingFingerprintV2({
        agentId: 'dataguard',
        rule: 'unsafe-migration',
        file: 'db/migration.sql',
        identity: ['source', 'sql', 'table', anchor],
      });
    const first: Finding = {
      id: 'first',
      fingerprint: fingerprint('accounts'),
      agentId: 'dataguard',
      title: 'Unsafe migration',
      body: 'Synthetic finding',
      severity: 'blocker',
      evidenceLevel: 'static_tool',
      confidence: 0.95,
      file: 'db/migration.sql',
      line: 12,
      status: 'open',
      headSha: 'a'.repeat(40),
    };
    const moved = { ...first, id: 'moved', line: 30, headSha: 'b'.repeat(40) };
    const distinct = { ...moved, id: 'distinct', fingerprint: fingerprint('orders') };
    const decision = computeAgentDecision({ findings: [first, moved, distinct] });
    expect(moved.fingerprint).toBe(first.fingerprint);
    expect(distinct.fingerprint).not.toBe(first.fingerprint);
    const fingerprintsById = new Map(
      [first, moved, distinct].map((finding) => [finding.id, finding.fingerprint]),
    );
    expect(
      decision.findingEvaluations.map(({ findingId }) => ({
        findingId,
        fingerprint: fingerprintsById.get(findingId),
      })),
    ).toEqual([
      { findingId: 'distinct', fingerprint: fingerprint('orders') },
      { findingId: 'first', fingerprint: fingerprint('accounts') },
    ]);
  });
});
