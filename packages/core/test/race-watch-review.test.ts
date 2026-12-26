import { describe, expect, it } from 'vitest';
import {
  RaceWatchFindingSchema,
  RACE_WATCH_MAX_EVIDENCE,
  buildRaceWatchPrompt,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'race-watch',
  title: 'Concurrent update',
  body: 'Concurrent operations can overwrite an update.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/worker.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'race-condition',
  concurrencyEvidence: 'Two workers read and write the same value without coordination.',
};

describe('RaceWatch review contract', () => {
  it('accepts every documented finding type at its model evidence ceiling', () => {
    expect(Object.keys(RACE_WATCH_MAX_EVIDENCE).sort()).toEqual([
      'deadlock',
      'ordering-risk',
      'race-condition',
      'unsafe-synchronization',
    ]);
    for (const [findingType, evidenceLevel] of Object.entries(RACE_WATCH_MAX_EVIDENCE)) {
      expect(evidenceLevel).toBe('model_inferred');
      expect(
        RaceWatchFindingSchema.safeParse({ ...finding, findingType, evidenceLevel }).success,
      ).toBe(true);
    }
  });
  it('rejects invalid types, elevated evidence, verdicts and malformed findings', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { verdict: 'approve' },
      { decision: 'approved' },
      { concurrencyEvidence: '  ' },
    ])
      expect(RaceWatchFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('preserves shared context as prefix and rejects a missing marker', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const messages = buildRaceWatchPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const scope of [
      'threads',
      'async tasks',
      'worker pools',
      'locks',
      'jobs',
      'event handlers',
    ])
      expect(messages[1].content).toContain(scope);
    expect(() => buildRaceWatchPrompt('unbound')).toThrow();
  });
});
