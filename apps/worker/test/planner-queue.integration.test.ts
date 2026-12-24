import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

describe.skipIf(process.env['CTR_PLANNER_DATABASE_TESTS'] !== '1')(
  'owned synthetic planner queue',
  () => {
    it('acknowledges verified comments, replays safely and isolates routes', async () => {
      const loader = fileURLToPath(
        new URL('../../../packages/db/node_modules/tsx/dist/loader.mjs', import.meta.url),
      );
      const script = fileURLToPath(new URL('./support/planner-queue-owned.mjs', import.meta.url));
      const result = await promisify(execFile)(process.execPath, ['--import', loader, script], {
        env: process.env,
        timeout: 150_000,
      });
      expect(JSON.parse(result.stdout)).toEqual({
        postgres: true,
        loopback: true,
        routing: 'fixture',
        creates: 3,
        acknowledgements: 4,
      });
    }, 155_000);
  },
);
