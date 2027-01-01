import { describe, expect, it, vi } from 'vitest';
import {
  authorizeOverrideAuditDecision,
  type OverrideAuditRecord,
  type OverrideTargetEvidence,
} from '../src/override-audit-decision.js';
import type { PermissionEvidence } from '../src/review-command-authorization.js';

const scope = { actorId: 11, repositoryId: 22, pullRequest: 33, head: 'a'.repeat(40) };
const context = { ...scope, verified: true as const };
const target: OverrideTargetEvidence = {
  ...scope,
  reviewId: 'review-1',
  state: 'incomplete',
  failClosed: true,
};
const allowed: PermissionEvidence = {
  ...scope,
  operation: 'override',
  decision: 'allow',
  permission: 'maintain',
};

function fakes() {
  const lookup = vi.fn(async () => allowed);
  const audit = vi.fn(async () => {});
  const readTarget = vi.fn(async () => target);
  const currentBinding = vi.fn(async () => scope);
  const restrictedAudit = vi.fn(
    async (_record: OverrideAuditRecord): Promise<'recorded' | 'duplicate' | 'conflict'> =>
      'recorded',
  );
  return { lookup, audit, target: readTarget, currentBinding, restrictedAudit };
}

const run = (deps: ReturnType<typeof fakes>, reason = 'incident 42', requestId = 'request-1') =>
  authorizeOverrideAuditDecision(`/review override ${reason}`, context, requestId, deps);

describe('override audit decision', () => {
  it('records actor, exact reason, review scope and SHA before returning an exception', async () => {
    const deps = fakes();
    expect(await run(deps, 'incident 42 /review full')).toEqual({
      status: 'exception',
      reviewId: 'review-1',
      scope,
      requestId: 'request-1',
    });
    expect(deps.restrictedAudit).toHaveBeenCalledWith({
      ...scope,
      reviewId: 'review-1',
      reason: 'incident 42 /review full',
      requestId: 'request-1',
    });
    expect(deps.restrictedAudit.mock.invocationCallOrder[0]).toBeLessThan(
      deps.currentBinding.mock.invocationCallOrder[0]!,
    );
    expect(JSON.stringify(deps.audit.mock.calls)).not.toContain('incident 42');
  });

  it('denies revoked permission without reading the target or writing restricted audit', async () => {
    const deps = fakes();
    deps.lookup.mockResolvedValueOnce({ ...allowed, decision: 'deny' });
    expect(await run(deps)).toEqual({ status: 'denied' });
    expect(deps.target).not.toHaveBeenCalled();
    expect(deps.restrictedAudit).not.toHaveBeenCalled();
  });

  it('checks the binding again after permission lookup and withholds a stale exception', async () => {
    const deps = fakes();
    deps.currentBinding.mockResolvedValueOnce({ ...scope, head: 'b'.repeat(40) });
    expect(await run(deps)).toEqual({ status: 'denied' });
    expect(deps.restrictedAudit).toHaveBeenCalledOnce();
  });

  it('does not override a blocking finding or any non-incomplete result', async () => {
    for (const changed of [
      { ...target, state: 'blocking' as const },
      { ...target, state: 'non_blocking' as const },
      { ...target, failClosed: false },
    ]) {
      const deps = fakes();
      deps.target.mockResolvedValueOnce(changed);
      expect(await run(deps)).toEqual({ status: 'denied' });
      expect(deps.restrictedAudit).not.toHaveBeenCalled();
    }
  });

  it('fails closed when the restricted audit fails', async () => {
    const deps = fakes();
    deps.restrictedAudit.mockRejectedValueOnce(new Error('private reason diagnostic test'));
    expect(await run(deps)).toEqual({ status: 'unavailable' });
    expect(deps.currentBinding).not.toHaveBeenCalled();
  });

  it('accepts an exact duplicate replay and denies a changed-reason replay', async () => {
    const deps = fakes();
    const records = new Map<string, OverrideAuditRecord>();
    deps.restrictedAudit.mockImplementation(async (record) => {
      const existing = records.get(record.requestId);
      if (!existing) {
        records.set(record.requestId, record);
        return 'recorded';
      }
      return JSON.stringify(existing) === JSON.stringify(record) ? 'duplicate' : 'conflict';
    });
    expect((await run(deps, 'incident 42', 'same-id')).status).toBe('exception');
    expect((await run(deps, 'incident 42', 'same-id')).status).toBe('exception');
    expect(await run(deps, 'different reason', 'same-id')).toEqual({ status: 'denied' });
  });

  it('does not leak rejected reasons into ordinary diagnostics', async () => {
    const deps = fakes();
    deps.lookup.mockResolvedValueOnce({ ...allowed, decision: 'deny' });
    await run(deps, 'private phrase');
    expect(JSON.stringify(deps.audit.mock.calls)).not.toContain('private phrase');
    expect(JSON.stringify(deps.restrictedAudit.mock.calls)).not.toContain('private phrase');
  });
});
