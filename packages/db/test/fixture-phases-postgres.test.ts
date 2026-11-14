import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';

it.skipIf(!process.env.CTR_FIXTURE_TESTS && !process.env.DB_TESTS_REQUIRED)(
  'records real owned PostgreSQL shutdown without changing fixture results',
  async () => {
    const fixture = await startDisposablePostgres();
    expect((await fixture.worker.query('SELECT 42 AS value')).rows[0].value).toBe(42);
    await fixture.close();
    for (
      let i = 0;
      i < 100 &&
      !fixture.cleanupPhases().some((event) => event.phase === 'supervisor shutdown-end');
      i++
    )
      await delay(10);
    const phases = fixture.cleanupPhases().map((event) => event.phase);
    expect(phases).toContain('supervisor pool-end');
    expect(phases).toContain('watchdog server-exit');
    expect(phases).toContain('watchdog remove-end');
    expect(phases).toContain('supervisor shutdown-end');
  },
  30000,
);
