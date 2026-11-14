import type { Pool } from 'pg';

/** Keep failed drops registered for the final retry, and attempt every owned schema. */
export async function cleanupSchemas(
  pool: Pick<Pool, 'query'>,
  schemas: string[],
  retained?: string,
): Promise<void> {
  const errors: unknown[] = [];
  for (const schema of [...schemas]) {
    if (schema === retained) continue;
    try {
      if (!/^(fixtures|unmigrated)_[0-9a-f]+$/.test(schema)) {
        throw new Error(`Invalid owned schema name: ${schema}`);
      }
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      schemas.splice(schemas.indexOf(schema), 1);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Failed to drop billing fixture schemas');
}

export async function closePools(pools: Pick<Pool, 'end'>[]): Promise<void> {
  const results = await Promise.allSettled(pools.map((pool) => pool.end()));
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, 'Failed to close billing fixture pools');
}
