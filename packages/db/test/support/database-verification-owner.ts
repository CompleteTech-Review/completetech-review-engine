// Test-only launcher owner. The parent test kills this exact process to prove
// that owned phases and clusters do not outlive an interrupted owner.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { runDatabaseVerification } from './database-verification.js';

const [temporaryParent, archiveParent, mode] = process.argv.slice(2);
if (!temporaryParent || !archiveParent) throw new Error('usage: owner <temp> <archive> [real]');
const phase = {
  name: 'hold',
  args: [
    '-e',
    "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.env.CTR_OWNER_PID_FILE, String(process.pid)); setInterval(() => {}, 1000);",
  ],
};
await runDatabaseVerification(
  { cwd: process.cwd(), temporaryParent, archiveParent },
  mode === 'real'
    ? { phases: [phase] }
    : {
        phases: [phase],
        start: async (temporary) => {
          await mkdir(join(temporary, 'ctrpg-owner', 'data'), { recursive: true });
          return {
            connection: {
              user: 'u',
              password: 'p',
              host: join(temporary, 'ctrpg-owner'),
              port: 5432,
            },
            processes: { supervisorPid: 0, watchdogPid: 0, serverPid: 0 },
            close: () => rm(join(temporary, 'ctrpg-owner'), { recursive: true }),
          };
        },
      },
);
