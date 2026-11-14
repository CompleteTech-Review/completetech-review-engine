import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { it, expect, afterAll } from 'vitest';
import { ownedChild } from './owned-child.js';

let child: ReturnType<typeof spawn>;
let close: Promise<unknown>;
it('times out without becoming a pass', async () => {
  if (process.env['REAP_BASELINE'] === '1') {
    child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)']);
    close = once(child, 'close');
  } else {
    const owned = ownedChild(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], {});
    child = owned.child;
    close = owned.closed;
  }
  await close;
}, 100);
it('next test observes child state', async () => {
  const running = child.exitCode === null && child.signalCode === null;
  console.info(`CHILD_RUNNING_AT_NEXT=${running}`);
  expect(running).toBe(process.env['REAP_BASELINE'] === '1');
  if (running) {
    child.kill('SIGKILL');
    await close;
  }
});
it('assertion failure still cleans the owned child', () => {
  const owned = ownedChild(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], {});
  child = owned.child;
  close = owned.closed;
  expect.fail('controlled assertion failure');
});
it('failure cleanup completed before next test', () => {
  console.info(`FAILURE_CHILD_RUNNING=${child.exitCode === null && child.signalCode === null}`);
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
});
afterAll(async () => {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await close;
});
