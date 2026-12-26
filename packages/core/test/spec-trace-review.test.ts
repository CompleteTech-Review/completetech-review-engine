import { describe, expect, it } from 'vitest';
import {
  SpecTraceFindingSchema,
  buildSpecTracePrompt,
  SPEC_TRACE_MAX_EVIDENCE,
  type DashboardSessionResponse,
  type DashboardSnapshotResponse,
  type DashboardReview,
  type DashboardReviewsResponse,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'spec-trace',
  title: 'Missing rule',
  body: 'The requirement is not implemented.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/service.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-requirement',
  requirement: 'REQ-1',
};

describe('SpecTrace review contract', () => {
  it('keeps SpecTrace and dashboard contracts available from the public entry point', () => {
    const session: DashboardSessionResponse = {
      tenantId: 'tenant',
      user: { id: 'id', login: 'user' },
      csrf: 'token',
    };
    const snapshot: DashboardSnapshotResponse = { state: 'unavailable', repositories: [] };
    const review: DashboardReview = { id: 'id', headSha: 'head', status: 'open', decision: null };
    const reviews: DashboardReviewsResponse = { reviews: [review] };
    expect([session.tenantId, snapshot.state, reviews.reviews[0]?.id]).toEqual([
      'tenant',
      'unavailable',
      'id',
    ]);
    expect(SpecTraceFindingSchema.safeParse(finding).success).toBe(true);
  });
  it('accepts each documented finding type at its ceiling', () => {
    for (const findingType of Object.keys(SPEC_TRACE_MAX_EVIDENCE)) {
      expect(SpecTraceFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
    }
  });
  it('rejects unknown types, unsupported evidence and free-text decisions', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { agentId: 'other' },
      { verdict: 'approve' },
      { decision: 'approved' },
      { requirement: '' },
    ])
      expect(SpecTraceFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('places unchanged shared context before specialist instructions', () => {
    const context = 'ctr-shared-pr-context-v1\nexample';
    const messages = buildSpecTracePrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    expect(messages[1]?.content).toContain('acceptance criteria');
    expect(() => buildSpecTracePrompt('unbound')).toThrow();
  });
});
