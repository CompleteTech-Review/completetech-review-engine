import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  close: vi.fn<() => Promise<void>>(),
  prepare: vi.fn(),
  abandon: vi.fn(),
}));

vi.mock('@ctr/db', () => ({
  openTenantDatabase: () => ({ close: fixture.close }),
  createCheckPublicationStore: () => ({
    prepare: fixture.prepare,
    abandon: fixture.abandon,
  }),
}));

import { runPublisherCli } from '../src/cli.js';

const tenantId = '10000000-0000-0000-0000-000000000001';
const runId = '10000000-0000-0000-0000-000000000002';
const environment = {
  PUBLISHER_TENANT_DATABASE_URL: 'postgresql://synthetic.invalid/publisher',
  PUBLISHER_DATABASE_SCHEMA: 'publisher_fixture',
  PUBLISHER_DASHBOARD_URL: 'https://dashboard.example/',
};

describe('publisher command signal-handler cleanup', () => {
  let previousInt: NodeJS.SignalsListener[];
  let previousTerm: NodeJS.SignalsListener[];
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    previousInt = process.listeners('SIGINT');
    previousTerm = process.listeners('SIGTERM');
    previousExitCode = process.exitCode;
    fixture.close.mockReset().mockResolvedValue(undefined);
    const intent = {
      publicationId: '10000000-0000-0000-0000-000000000003',
      binding: { headSha: 'a'.repeat(40) },
      phase: 'cancelled',
    };
    fixture.prepare.mockReset().mockResolvedValue(intent);
    fixture.abandon.mockReset().mockResolvedValue(intent);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    // A failing counterfactual must not leave this test's command listeners in
    // the Vitest process. Each file runs in its own isolated worker.
    for (const listener of process.listeners('SIGINT'))
      if (!previousInt.includes(listener)) process.removeListener('SIGINT', listener);
    for (const listener of process.listeners('SIGTERM'))
      if (!previousTerm.includes(listener)) process.removeListener('SIGTERM', listener);
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
  });

  it('removes owned handlers even when database close rejects, preserving the failure', async () => {
    const failure = new Error('synthetic close failure');
    fixture.close.mockRejectedValue(failure);

    await expect(runPublisherCli(['abandon', tenantId, runId], environment)).rejects.toBe(failure);

    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(process.listeners('SIGINT')).toEqual(previousInt);
    expect(process.listeners('SIGTERM')).toEqual(previousTerm);
  });

  it('removes owned handlers after successful close without changing cancellation disposition', async () => {
    await runPublisherCli(['abandon', tenantId, runId], environment);

    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(process.listeners('SIGINT')).toEqual(previousInt);
    expect(process.listeners('SIGTERM')).toEqual(previousTerm);
    expect(process.exitCode).toBe(2);
  });
});
