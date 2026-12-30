import { describe, expect, it, vi } from 'vitest';
import { REVIEW_COMMAND_HELP } from '@ctr/core';
import { deliverReviewCommandHelp } from '../src/review-command-help.js';
import type { PermissionEvidence } from '../src/review-command-authorization.js';

const context = {
  verified: true as const,
  reviewCommandAttempt: true,
  actorId: 1,
  repositoryId: 2,
  pullRequest: 3,
  head: 'a'.repeat(40),
  commentId: 4,
};

function fakes() {
  const lookup = vi.fn(
    async (
      request: Pick<PermissionEvidence, 'actorId' | 'repositoryId' | 'pullRequest' | 'head'> &
        Readonly<{ operation: PermissionEvidence['operation'] }>,
    ) => ({
      ...request,
      decision: 'allow' as const,
      permission: 'write' as const,
    }),
  );
  const audit = vi.fn(async (_record: { operation: string; outcome: string }) => {});
  return {
    authorization: { lookup, audit },
    authorizeReply: vi.fn(
      async (_request: {
        actorId: number;
        repositoryId: number;
        pullRequest: number;
        head: string;
        commentId: number;
        deliveryId: string;
      }) => true,
    ),
    write: vi.fn(
      async (_request: {
        actorId: number;
        repositoryId: number;
        pullRequest: number;
        head: string;
        commentId: number;
        deliveryId: string;
        body: string;
      }) => {},
    ),
  };
}

describe('review command help delivery', () => {
  it.each(['arbitrary private text', '/review full extra', ''])(
    'delivers only constant help for a classified malformed attempt: %s',
    async (input) => {
      const deps = fakes();
      expect(await deliverReviewCommandHelp(input, context, deps)).toEqual({ status: 'written' });
      expect(deps.authorization.audit).toHaveBeenCalledWith({
        operation: 'unrecognized',
        outcome: 'unrecognized',
      });
      expect(deps.authorizeReply).toHaveBeenCalledOnce();
      expect(deps.write).toHaveBeenCalledOnce();
      expect(deps.write.mock.calls[0]![0]).toMatchObject({
        body: REVIEW_COMMAND_HELP,
        actorId: context.actorId,
        repositoryId: context.repositoryId,
        pullRequest: context.pullRequest,
        head: context.head,
        commentId: context.commentId,
      });
      if (input) {
        expect(
          JSON.stringify([
            deps.authorization.audit.mock.calls,
            deps.authorizeReply.mock.calls,
            deps.write.mock.calls,
          ]),
        ).not.toContain(input);
      }
    },
  );

  it('ignores unrelated discussion before audit, authorization or writing', async () => {
    const deps = fakes();
    expect(
      await deliverReviewCommandHelp(
        'please review this paragraph',
        {
          ...context,
          reviewCommandAttempt: false,
        },
        deps,
      ),
    ).toEqual({ status: 'ignored' });
    expect(deps.authorization.audit).not.toHaveBeenCalled();
    expect(deps.authorizeReply).not.toHaveBeenCalled();
    expect(deps.write).not.toHaveBeenCalled();
  });

  it.each([
    { verified: false },
    { repositoryId: 0 },
    { pullRequest: 0 },
    { commentId: 0 },
    { head: '' },
  ])('ignores unbound or unverified ingress context %#', async (override) => {
    const deps = fakes();
    expect(await deliverReviewCommandHelp('bad input', { ...context, ...override }, deps)).toEqual({
      status: 'ignored',
    });
    expect(deps.authorization.audit).not.toHaveBeenCalled();
    expect(deps.write).not.toHaveBeenCalled();
  });

  it('keeps recognized commands on the existing authorization path', async () => {
    const deps = fakes();
    expect(await deliverReviewCommandHelp('/review', context, deps)).toEqual({
      status: 'authorized',
      command: { kind: 'review' },
      scope: {
        actorId: context.actorId,
        repositoryId: context.repositoryId,
        pullRequest: context.pullRequest,
        head: context.head,
      },
    });
    expect(deps.authorization.audit).toHaveBeenCalledWith({
      operation: 'review',
      outcome: 'allowed',
    });
    expect(deps.authorizeReply).not.toHaveBeenCalled();
    expect(deps.write).not.toHaveBeenCalled();
  });

  it('does not write when current reply authorization is denied or unavailable', async () => {
    const denied = fakes();
    denied.authorizeReply.mockResolvedValueOnce(false);
    expect(await deliverReviewCommandHelp('unknown', context, denied)).toEqual({
      status: 'denied',
    });
    expect(denied.write).not.toHaveBeenCalled();

    const unavailable = fakes();
    unavailable.authorizeReply.mockRejectedValueOnce(new Error('private authorization detail'));
    expect(await deliverReviewCommandHelp('unknown', context, unavailable)).toEqual({
      status: 'unavailable',
    });
    expect(unavailable.write).not.toHaveBeenCalled();
    expect(JSON.stringify(unavailable)).not.toContain('private authorization detail');
  });

  it('withholds help if its audit fails', async () => {
    const deps = fakes();
    deps.authorization.audit.mockRejectedValueOnce(new Error('private audit detail'));
    expect(await deliverReviewCommandHelp('unknown', context, deps)).toEqual({
      status: 'unavailable',
    });
    expect(deps.authorizeReply).not.toHaveBeenCalled();
    expect(deps.write).not.toHaveBeenCalled();
    expect(JSON.stringify(deps.authorization.audit.mock.calls)).not.toContain(
      'private audit detail',
    );
  });

  it('uses a stable delivery identity for duplicate deliveries', async () => {
    const deps = fakes();
    await deliverReviewCommandHelp('unknown', context, deps);
    await deliverReviewCommandHelp('unknown', context, deps);
    expect(deps.write).toHaveBeenCalledTimes(2);
    expect(deps.write.mock.calls[0]![0].deliveryId).toBe(deps.write.mock.calls[1]![0].deliveryId);
    expect(deps.write.mock.calls[0]![0].body).toBe(REVIEW_COMMAND_HELP);
  });

  it('returns unavailable after uncertain writer completion and keeps retry identity stable', async () => {
    const deps = fakes();
    deps.write.mockRejectedValueOnce(new Error('private writer detail'));
    expect(await deliverReviewCommandHelp('unknown', context, deps)).toEqual({
      status: 'unavailable',
    });
    expect(await deliverReviewCommandHelp('unknown', context, deps)).toEqual({ status: 'written' });
    expect(deps.write.mock.calls[0]![0].deliveryId).toBe(deps.write.mock.calls[1]![0].deliveryId);
    expect(JSON.stringify(deps.write.mock.calls)).not.toContain('private writer detail');
  });
});
