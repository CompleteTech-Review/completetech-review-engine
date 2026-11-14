import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ownedChild } from './support/owned-child.js';

const config = fileURLToPath(new URL('./support/timeout-vitest.config.mjs', import.meta.url));
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
describe('owned child test lifecycle', () => {
  it.each([
    ['baseline', '1', 'true'],
    ['cleanup', '0', 'false'],
  ])(
    '%s observes the timed-out child before the next test',
    (_label, baseline, running) => {
      const result = spawnSync(
        process.execPath,
        [vitest, 'run', '--config', config, '--silent=false'],
        {
          env: { ...process.env, REAP_BASELINE: baseline },
          encoding: 'utf8',
          timeout: 15000,
        },
      );
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(output).toContain('Test timed out');
      expect(output).toContain(`CHILD_RUNNING_AT_NEXT=${running}`);
      expect(output).toContain('FAILURE_CHILD_RUNNING=false');
      expect(output).toContain('controlled assertion failure');
    },
    20000,
  );
  it('observes a normal exit', async () => {
    const { closed } = ownedChild(process.execPath, ['-e', 'process.exit(0)'], {});
    expect((await closed).code).toBe(0);
  });
  it('observes a spawn failure and its close', async () => {
    const { closed } = ownedChild('/nonexistent/ctr-child-executable', [], {});
    expect((await closed).error?.message).toContain('ENOENT');
  });
});
