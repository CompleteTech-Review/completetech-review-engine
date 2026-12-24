import type { FastifyInstance } from 'fastify';
import { parseConfig } from '@ctr/config';
import { buildApp } from './app.js';

export function buildSqliteDevelopmentApp(
  databasePath: string,
  environment = process.env.NODE_ENV,
): FastifyInstance {
  if (environment !== 'development') {
    throw new Error('SQLite API mode requires NODE_ENV=development');
  }

  return buildApp({
    config: parseConfig({ NODE_ENV: 'development', HOST: '127.0.0.1', LOG_LEVEL: 'silent' }),
    sqliteDevelopment: { databasePath },
  });
}
