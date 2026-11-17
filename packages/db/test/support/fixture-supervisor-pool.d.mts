import type pg from 'pg';
import type { PoolConfig } from 'pg';

export function createSupervisorPool(
  driver: typeof pg,
  options: PoolConfig,
  onError: (error: Error, client?: pg.PoolClient) => void,
): { pool: pg.Pool; end(): Promise<void> };
