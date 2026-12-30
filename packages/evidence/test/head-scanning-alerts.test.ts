import { describe, expect, it, vi } from 'vitest';
import { ingestHeadScanningAlerts, type AlertPage } from '../src/head-scanning-alerts.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const permission = { ...scope, security: 'read' as const };
const alert = {
  ...scope,
  alertNumber: 7,
  toolId: 'scanner',
  ruleId: 'rule',
  message: 'diagnostic',
  severity: 'warning' as const,
  path: 'src/a.ts',
  startLine: 2,
  endLine: 3,
};
const page = (alerts: (typeof alert)[], next: string | null = null): AlertPage => ({
  ...scope,
  alerts,
  next,
});
const provenance = () => ({ toolName: 'scanner', toolVersion: '1', tier: 1 as const });
const run = (pages: AlertPage[], grant: typeof permission | null = permission) => {
  const read = vi.fn(async () => pages.shift()!);
  return {
    read,
    result: ingestHeadScanningAlerts({
      scope,
      permission: grant,
      source: { read },
      toolProvenance: provenance,
    }),
  };
};

describe('head scanning alerts', () => {
  it('keeps the admitted scope when the caller mutates it during a read', async () => {
    const mutableScope = { ...scope };
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const read = vi.fn(async (requestedScope: typeof scope): Promise<AlertPage> => {
      await pending;
      expect(Object.isFrozen(requestedScope)).toBe(true);
      return { ...requestedScope, alerts: [{ ...alert, ...requestedScope }], next: null };
    });
    const result = ingestHeadScanningAlerts({
      scope: mutableScope,
      permission: { ...permission },
      source: { read },
      toolProvenance: provenance,
    });
    mutableScope.repositoryId = 3;
    resume();
    expect(await result).toMatchObject({
      status: 'complete',
      alerts: [{ identity: { installationId: 1, repositoryId: 2, alertNumber: 7 } }],
    });
    expect(read).toHaveBeenCalledWith(scope, null, undefined);
  });
  it('does not read without a trusted matching security grant', async () => {
    for (const grant of [
      null,
      { ...permission, security: 'none' as never },
      { ...permission, repositoryId: 3 },
      { ...permission, headSha: 'b'.repeat(40) },
    ]) {
      const attempt = run([page([alert])], grant);
      expect(await attempt.result).toEqual({ status: 'permission_unavailable' });
      expect(attempt.read).not.toHaveBeenCalled();
    }
  });
  it('keeps only instances confirmed at the head with trusted static provenance', async () => {
    const stale = { ...alert, headSha: 'b'.repeat(40), message: 'stale' };
    const { result } = run([page([stale, alert])]);
    expect(await result).toMatchObject({
      status: 'complete',
      alerts: [
        {
          identity: { installationId: 1, repositoryId: 2, alertNumber: 7, toolId: 'scanner' },
          evidence: {
            evidenceLevel: 'static_tool',
            tool: { name: 'scanner', version: '1' },
            results: [{ path: 'src/a.ts', message: 'diagnostic' }],
          },
        },
      ],
    });
  });
  it('deduplicates replayed observations and rejects conflicting current identities', async () => {
    const replay = run([page([alert], 'next'), page([alert])]);
    expect(await replay.result).toMatchObject({
      status: 'complete',
      alerts: [{ identity: { alertNumber: 7 } }],
    });
    const conflict = run([page([alert], 'next'), page([{ ...alert, message: 'different' }])]);
    await expect(conflict.result).rejects.toThrow();
  });
  it('rejects cross-scope instances, unsafe paths and untrusted tools', async () => {
    for (const value of [
      { ...alert, repositoryId: 3 },
      { ...alert, path: '../secret' },
      { ...alert, path: '/absolute' },
    ]) {
      await expect(run([page([value])]).result).rejects.toThrow();
    }
    await expect(
      ingestHeadScanningAlerts({
        scope,
        permission,
        source: { read: async () => page([alert]) },
        toolProvenance: () => ({ toolName: '', toolVersion: '1', tier: 1 }),
      }),
    ).rejects.toThrow();
  });
  it('distinguishes empty complete, repeated cursor and bounded incomplete pagination', async () => {
    expect(await run([page([])]).result).toEqual({ status: 'complete', scope, alerts: [] });
    expect(await run([page([alert], 'a'), page([alert], 'a')]).result).toEqual({
      status: 'incomplete',
    });
    const read = vi.fn(async () => page([alert], String(read.mock.calls.length)));
    expect(
      await ingestHeadScanningAlerts({
        scope,
        permission,
        source: { read },
        toolProvenance: provenance,
      }),
    ).toEqual({ status: 'incomplete' });
    expect(read).toHaveBeenCalledTimes(10);
  });
  it('propagates source failure and rejects mismatched page scope', async () => {
    await expect(
      ingestHeadScanningAlerts({
        scope,
        permission,
        source: {
          read: async () => {
            throw new Error('offline');
          },
        },
        toolProvenance: provenance,
      }),
    ).rejects.toThrow('offline');
    await expect(run([{ ...page([]), installationId: 9 }]).result).rejects.toThrow();
  });
});
