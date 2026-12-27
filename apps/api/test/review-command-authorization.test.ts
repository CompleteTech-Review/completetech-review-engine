import { describe, expect, it, vi } from 'vitest';
import { REVIEW_COMMAND_HELP } from '@ctr/core';
import {
  authorizeReviewCommand,
  type PermissionEvidence,
} from '../src/review-command-authorization.js';

const scope = { actorId: 1, repositoryId: 2, pullRequest: 3, head: 'a'.repeat(40) };
const context = { verified: true as const, ...scope };
const evidence = (operation: PermissionEvidence['operation']): PermissionEvidence => ({
  ...scope,
  operation,
  decision: 'allow',
  permission: 'write',
});

function fakes(value: PermissionEvidence | null) {
  const lookup = vi.fn(async () => value);
  const audit = vi.fn(async () => {});
  return { lookup, audit };
}

describe('review command authorization', () => {
  it('authorizes an ordinary review only after the exact decision and audit', async () => {
    const deps = fakes(evidence('review'));
    const result = await authorizeReviewCommand('/review', context, deps);
    expect(result).toEqual({ status: 'authorized', command: { kind: 'review' }, scope });
    expect(deps.lookup).toHaveBeenCalledWith({ ...scope, operation: 'review' });
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'review', outcome: 'allowed' });
    expect(deps.lookup.mock.invocationCallOrder[0]).toBeLessThan(
      deps.audit.mock.invocationCallOrder[0]!,
    );
  });

  it('never treats ordinary review authority as override authority', async () => {
    const deps = fakes(evidence('review'));
    const result = await authorizeReviewCommand('/review override private reason', context, deps);
    expect(result).toEqual({ status: 'denied' });
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'override', outcome: 'denied' });
    expect(JSON.stringify(deps.audit.mock.calls)).not.toContain('private reason');
    const denied = fakes({ ...evidence('override'), decision: 'deny' });
    expect(await authorizeReviewCommand('/review override reason', context, denied)).toEqual({
      status: 'denied',
    });
  });

  it.each(['actorId', 'repositoryId', 'pullRequest', 'head'] as const)(
    'denies mismatched evidence for %s',
    async (field) => {
      const deps = fakes({
        ...evidence('review'),
        [field]: field === 'head' ? 'b'.repeat(40) : 999,
      });
      expect(await authorizeReviewCommand('/review', context, deps)).toEqual({ status: 'denied' });
      expect(deps.audit).toHaveBeenCalledWith({ operation: 'review', outcome: 'denied' });
    },
  );

  it.each(['read', 'triage', 'none'] as const)(
    'requires write level for full: %s',
    async (permission) => {
      const deps = fakes({ ...evidence('full'), permission });
      expect(await authorizeReviewCommand('/review full', context, deps)).toEqual({
        status: 'denied',
      });
    },
  );
  it.each(['write', 'maintain', 'admin'] as const)(
    'accepts an exact full grant with %s',
    async (permission) => {
      const deps = fakes({ ...evidence('full'), permission });
      expect((await authorizeReviewCommand('/review full', context, deps)).status).toBe(
        'authorized',
      );
    },
  );

  it('does not look up permission for an unverified or invalid scope', async () => {
    const deps = fakes(evidence('review'));
    expect(await authorizeReviewCommand('/review', { ...context, verified: false }, deps)).toEqual({
      status: 'denied',
    });
    expect(await authorizeReviewCommand('/review', { ...context, head: '' }, deps)).toEqual({
      status: 'denied',
    });
    expect(deps.lookup).not.toHaveBeenCalled();
    expect(deps.audit).toHaveBeenCalledTimes(2);
  });

  it('returns constant help and audits malformed input without lookup or raw text', async () => {
    const deps = fakes(evidence('review'));
    expect(await authorizeReviewCommand('/review full secret', context, deps)).toEqual({
      status: 'help',
      help: REVIEW_COMMAND_HELP,
    });
    expect(deps.lookup).not.toHaveBeenCalled();
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'unrecognized', outcome: 'unrecognized' });
    expect(JSON.stringify(deps.audit.mock.calls)).not.toContain('secret');
  });

  it('fails closed and audits unavailable permission, including thrown lookups', async () => {
    const deps = fakes(null);
    expect(await authorizeReviewCommand('/review', context, deps)).toEqual({
      status: 'unavailable',
    });
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'review', outcome: 'unavailable' });
    deps.lookup.mockRejectedValueOnce(new Error('secret'));
    expect(await authorizeReviewCommand('/review', context, deps)).toEqual({
      status: 'unavailable',
    });
  });

  it.each(['/review', '/review override reason', 'bad'])(
    'returns no authorization or help if audit fails: %s',
    async (input) => {
      const deps = fakes(evidence(input.includes('override') ? 'override' : 'review'));
      deps.audit.mockRejectedValueOnce(new Error('secret'));
      expect(await authorizeReviewCommand(input, context, deps)).toEqual({ status: 'unavailable' });
    },
  );

  it('allows an explicit override decision and keeps its reason out of audit', async () => {
    const deps = fakes(evidence('override'));
    expect(await authorizeReviewCommand('/review override sensitive', context, deps)).toEqual({
      status: 'authorized',
      command: { kind: 'override', reason: 'sensitive' },
      scope,
    });
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'override', outcome: 'allowed' });
  });
  it('isolates concurrent requests and waits for each audit before returning', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lookup = vi.fn(
      async (request: typeof scope & { operation: PermissionEvidence['operation'] }) => ({
        ...request,
        decision: 'allow' as const,
        permission: 'write' as const,
      }),
    );
    const audit = vi.fn(async (record: { operation: string }) => {
      if (record.operation === 'review') await blocked;
    });
    let finished = false;
    const first = authorizeReviewCommand('/review', context, { lookup, audit }).then((result) => {
      finished = true;
      return result;
    });
    const second = await authorizeReviewCommand('/review override secret', context, {
      lookup,
      audit,
    });
    expect(second.status).toBe('authorized');
    expect(finished).toBe(false);
    release();
    expect((await first).status).toBe('authorized');
    expect(audit).toHaveBeenCalledTimes(2);
  });
});
