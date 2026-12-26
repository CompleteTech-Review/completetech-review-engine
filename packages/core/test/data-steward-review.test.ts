import { describe, expect, it } from 'vitest';
import {
  DataStewardFindingSchema,
  DATA_STEWARD_MAX_EVIDENCE,
  buildDataStewardPrompt,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'data-steward',
  title: 'Deletion misses a copy',
  body: 'The downstream copy is not removed.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/deletion.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'incomplete-deletion',
  dataEvidence: 'The deletion path omits the downstream store.',
};

describe('DataSteward review contract', () => {
  it('accepts each documented finding type at its evidence ceiling', () => {
    expect(Object.keys(DATA_STEWARD_MAX_EVIDENCE).sort()).toEqual([
      'data-quality-defect',
      'incomplete-deletion',
      'retention-gap',
    ]);
    for (const [findingType, evidenceLevel] of Object.entries(DATA_STEWARD_MAX_EVIDENCE)) {
      expect(evidenceLevel).toBe('model_inferred');
      expect(
        DataStewardFindingSchema.safeParse({ ...finding, findingType, evidenceLevel }).success,
      ).toBe(true);
    }
  });
  it('rejects elevated evidence, invalid findings and free-text decisions', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { verdict: 'approve' },
      { decision: 'approved' },
      { dataEvidence: '  ' },
      { file: '' },
    ])
      expect(DataStewardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('keeps the shared context as the prefix and covers the review scope', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const messages = buildDataStewardPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const scope of [
      'ingestion',
      'transformations',
      'lineage',
      'classification',
      'retention',
      'deletion',
    ])
      expect(messages[1].content).toContain(scope);
    expect(() => buildDataStewardPrompt('unbound')).toThrow();
  });
});
