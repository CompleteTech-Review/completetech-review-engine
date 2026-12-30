import { describe, expect, it, vi } from 'vitest';
import {
  authorizeReviewCommand,
  type PermissionEvidence,
} from '../src/review-command-authorization.js';

const scope = { actorId: 11, repositoryId: 22, pullRequest: 33, head: 'a'.repeat(40) };
const context = { verified: true as const, ...scope };
const reason = 'dismissal reason private-phrase';
const input = `/review dismiss ${reason}`;
const evidence = (
  operation: PermissionEvidence['operation'],
  overrides: Partial<PermissionEvidence> = {},
): PermissionEvidence => ({
  ...scope,
  operation,
  decision: 'allow',
  permission: 'write',
  ...overrides,
});

function ports(value: PermissionEvidence) {
  return {
    lookup: vi.fn(async () => value),
    audit: vi.fn(async () => {}),
  };
}

function expectNoReason(audit: ReturnType<typeof ports>['audit']) {
  expect(JSON.stringify(audit.mock.calls)).not.toContain(reason);
}

describe('dismiss command authorization and audit', () => {
  it.each(['review', 'override'] as const)(
    'does not accept a %s grant for dismiss',
    async (operation) => {
      const deps = ports(evidence(operation));

      expect(await authorizeReviewCommand(input, context, deps)).toEqual({ status: 'denied' });
      expect(deps.lookup).toHaveBeenCalledTimes(1);
      expect(deps.lookup).toHaveBeenCalledWith({ ...scope, operation: 'dismiss' });
      expect(deps.audit).toHaveBeenCalledTimes(1);
      expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'denied' });
      expectNoReason(deps.audit);
    },
  );

  it('rejects an otherwise exact dismiss grant for an older head', async () => {
    const deps = ports(evidence('dismiss', { head: 'b'.repeat(40) }));

    expect(await authorizeReviewCommand(input, context, deps)).toEqual({ status: 'denied' });
    expect(deps.lookup).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'denied' });
    expectNoReason(deps.audit);
  });

  it('returns an exact dismiss decision only after the audit acknowledges it', async () => {
    let acknowledge!: () => void;
    const acknowledgement = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const deps = ports(evidence('dismiss'));
    deps.audit.mockImplementation(async () => acknowledgement);

    let completed = false;
    const pending = authorizeReviewCommand(input, context, deps).then((result) => {
      completed = true;
      return result;
    });
    await vi.waitFor(() => expect(deps.audit).toHaveBeenCalledTimes(1));
    expect(completed).toBe(false);
    expectNoReason(deps.audit);

    acknowledge();
    expect(await pending).toEqual({
      status: 'authorized',
      command: { kind: 'dismiss', reason },
      scope,
    });
    expect(deps.lookup).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'allowed' });
    expectNoReason(deps.audit);
  });

  it('withholds the command and reason when the dismiss audit rejects', async () => {
    const deps = ports(evidence('dismiss'));
    deps.audit.mockRejectedValueOnce(new Error(reason));

    const result = await authorizeReviewCommand(input, context, deps);
    expect(result).toEqual({ status: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain(reason);
    expect(deps.lookup).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'dismiss', outcome: 'allowed' });
    expectNoReason(deps.audit);
  });

  it('rejects a blank dismiss reason without looking up permission', async () => {
    const deps = ports(evidence('dismiss'));

    const result = await authorizeReviewCommand('/review dismiss   ', context, deps);
    expect(result.status).toBe('help');
    expect(deps.lookup).not.toHaveBeenCalled();
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith({ operation: 'unrecognized', outcome: 'unrecognized' });
    expectNoReason(deps.audit);
  });
});
