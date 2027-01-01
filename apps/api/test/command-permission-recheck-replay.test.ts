import { describe, expect, it, vi } from 'vitest';
import {
  authorizeReviewCommand,
  type PermissionEvidence,
} from '../src/review-command-authorization.js';

const scope = { actorId: 17, repositoryId: 29, pullRequest: 41, head: 'a'.repeat(40) };
const context = { verified: true as const, ...scope };

function evidence(
  operation: PermissionEvidence['operation'],
  permission: PermissionEvidence['permission'],
): PermissionEvidence {
  return { ...scope, operation, permission, decision: 'allow' };
}

describe('command permission recheck replay', () => {
  it('looks up each call independently and waits for its own audit acknowledgement', async () => {
    const [firstGrant, downgraded, unavailable, restored, ordinaryReview] = [
      evidence('full', 'write'),
      evidence('full', 'read'),
      null,
      evidence('full', 'write'),
      evidence('review', 'write'),
    ] as const;
    const scripted = [firstGrant, downgraded, unavailable, restored, ordinaryReview];
    let lookupIndex = 0;
    const lookup = vi.fn(
      async (_request: typeof scope & { operation: PermissionEvidence['operation'] }) => {
        const item = scripted[lookupIndex++];
        if (item === null) return null;
        return item;
      },
    );

    let releaseFirstAudit!: () => void;
    let firstAuditEntered!: () => void;
    const firstAuditGate = new Promise<void>((resolve) => {
      releaseFirstAudit = resolve;
    });
    const firstAuditStarted = new Promise<void>((resolve) => {
      firstAuditEntered = resolve;
    });
    const auditRecords: Array<{ operation: string; outcome: string }> = [];
    const audit = vi.fn(async (record: { operation: string; outcome: string }) => {
      auditRecords.push({ ...record });
      if (auditRecords.length === 1) {
        firstAuditEntered();
        await firstAuditGate;
      } else if (auditRecords.length === 4) {
        throw new Error('private audit transport detail');
      }
    });

    let firstFinished = false;
    const first = authorizeReviewCommand('/review full', context, { lookup, audit }).then(
      (result) => {
        firstFinished = true;
        return result;
      },
    );
    await firstAuditStarted;

    const downgradedResult = await authorizeReviewCommand('/review full', context, {
      lookup,
      audit,
    });
    const unavailableResult = await authorizeReviewCommand('/review full', context, {
      lookup,
      audit,
    });
    const restoredAuditFailure = await authorizeReviewCommand('/review full', context, {
      lookup,
      audit,
    });
    const ordinaryResult = await authorizeReviewCommand('/review', context, { lookup, audit });

    expect(downgradedResult).toEqual({ status: 'denied' });
    expect(unavailableResult).toEqual({ status: 'unavailable' });
    expect(restoredAuditFailure).toEqual({ status: 'unavailable' });
    expect(ordinaryResult).toEqual({
      status: 'authorized',
      command: { kind: 'review' },
      scope,
    });
    expect(firstFinished).toBe(false);

    releaseFirstAudit();
    expect(await first).toEqual({
      status: 'authorized',
      command: { kind: 'full' },
      scope,
    });

    expect(lookup).toHaveBeenCalledTimes(5);
    expect(lookup.mock.calls.map(([request]) => request)).toEqual([
      { ...scope, operation: 'full' },
      { ...scope, operation: 'full' },
      { ...scope, operation: 'full' },
      { ...scope, operation: 'full' },
      { ...scope, operation: 'review' },
    ]);
    expect(audit).toHaveBeenCalledTimes(5);
    expect(auditRecords).toEqual([
      { operation: 'full', outcome: 'allowed' },
      { operation: 'full', outcome: 'denied' },
      { operation: 'full', outcome: 'unavailable' },
      { operation: 'full', outcome: 'allowed' },
      { operation: 'review', outcome: 'allowed' },
    ]);
    expect(JSON.stringify(auditRecords)).not.toMatch(/17|29|41|private|transport|detail|a{40}/);
  });
});
