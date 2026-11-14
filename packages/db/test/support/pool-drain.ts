import type { Pool, PoolClient } from 'pg';

/** Track client lifetime independently of pg-pool's end promise. */
export class PoolDrain {
  private readonly endings = new Set<Promise<void>>();
  private readonly errors: unknown[] = [];
  private readonly poolClients = new Map<Pool, Set<PoolClient>>();

  track(pool: Pool): void {
    const clients = new Set<PoolClient>();
    this.poolClients.set(pool, clients);
    pool.on('error', (error: Error) => this.errors.push(error));
    pool.on('connect', (client: PoolClient) => {
      clients.add(client);
      client.on('error', (error: Error) => this.errors.push(error));
      const ended = new Promise<void>((resolve) => {
        client.once('end', () => {
          clients.delete(client);
          resolve();
        });
      });
      this.endings.add(ended);
      void ended.then(() => this.endings.delete(ended));
    });
  }

  clientPids(pool: Pool): number[] {
    return [...(this.poolClients.get(pool) ?? [])].map(
      (client) => (client as PoolClient & { processID: number }).processID,
    );
  }

  async end(pool: Pool): Promise<void> {
    await pool.end();
  }

  async wait(): Promise<void> {
    while (this.endings.size) await Promise.all(this.endings);
  }

  assertHealthy(): void {
    if (this.errors.length)
      throw new AggregateError(this.errors, 'disposable PostgreSQL connection failed');
  }
}

/** Keep the server alive until pools, external sessions and client end events settle. */
export async function drainFixturePools(
  drain: PoolDrain,
  pools: Pool[],
  admin: Pool,
  timeoutMs = 1000,
): Promise<void> {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        const results = await Promise.allSettled(pools.map((pool) => drain.end(pool)));
        const rejected = results.filter((result) => result.status === 'rejected');
        if (rejected.length)
          throw new AggregateError(
            rejected.map((result) => result.reason),
            'fixture pool drain failed',
          );
        if (cancelled) return;
        // The private cluster has no unrelated client backends. This includes
        // application-owned pools that cannot be registered with the fixture.
        while (!cancelled) {
          const result = await admin.query<{ remaining: string }>(
            "SELECT count(*)::text AS remaining FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() AND NOT (pid = ANY($1::int[]))",
            [drain.clientPids(admin)],
          );
          if (cancelled) return;
          if (result.rows[0]?.remaining === '0') break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (cancelled) return;
        await drain.end(admin);
        await drain.wait();
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('fixture connections were not released')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    cancelled = true;
    if (timer) clearTimeout(timer);
  }
}
