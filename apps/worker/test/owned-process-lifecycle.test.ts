import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { cleanOwnedProcessExit, watchOwnedProcess } from './support/owned-process-lifecycle.js';

async function ownedChild(source: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'ignore'] });
  const ready = once(child.stdout!, 'data');
  await ready;
  return child;
}

describe('owned service lifecycle cannot turn abnormal teardown into passing evidence', () => {
  it('accepts only a graceful expected shutdown and makes repeated cleanup idempotent', async () => {
    const child = await ownedChild(
      "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000); process.stdout.write('ready');",
    );
    const unexpected = vi.fn();
    const lifecycle = watchOwnedProcess(child, unexpected);
    const closing = lifecycle.close();
    expect(lifecycle.close()).toBe(closing);
    const result = await closing;
    expect(cleanOwnedProcessExit(result)).toBe(true);
    expect(result).toEqual({
      code: 0,
      signal: null,
      unexpected: false,
      forced: false,
      launchFailed: false,
    });
    expect(unexpected).not.toHaveBeenCalled();
  });

  it.each([0, 7])('rejects an early service exit even when its code is %s', async (code) => {
    const child = await ownedChild(
      `process.on('SIGUSR1', () => process.exit(${code})); setInterval(() => {}, 1000); process.stdout.write('ready');`,
    );
    const unexpected = vi.fn();
    const lifecycle = watchOwnedProcess(child, unexpected);
    const closed = once(child, 'close');
    child.kill('SIGUSR1');
    await closed;
    const result = await lifecycle.close();
    expect(result.unexpected).toBe(true);
    expect(cleanOwnedProcessExit(result)).toBe(false);
    expect(unexpected).toHaveBeenCalledOnce();
  });

  it('rejects forced escalation and awaits the exact child close', async () => {
    const child = await ownedChild(
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready');",
    );
    const lifecycle = watchOwnedProcess(child, vi.fn(), 50);
    const result = await lifecycle.close();
    expect(result).toMatchObject({ code: null, signal: 'SIGKILL', forced: true });
    expect(child.signalCode).toBe('SIGKILL');
    expect(cleanOwnedProcessExit(result)).toBe(false);
  });
});
