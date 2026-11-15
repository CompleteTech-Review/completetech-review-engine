import type { QueryResult, QueryResultRow } from 'pg';
import type { TenantDatabase, TenantQueries } from '../../src/tenant-database.js';

const categories = [
  'lock_timeout',
  'deadlock',
  'serialization',
  'query_canceled',
  'other',
] as const;
type Category = (typeof categories)[number];

function category(error: unknown): Category {
  try {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
    switch (code) {
      case '55P03':
        return 'lock_timeout';
      case '40P01':
        return 'deadlock';
      case '40001':
        return 'serialization';
      case '57014':
        return 'query_canceled';
      default:
        return 'other';
    }
  } catch {
    return 'other';
  }
}

/** One instance per acceptance. Observations include query errors recovered by retries. */
export function replayDiagnostics(database: TenantDatabase, report: (line: string) => void) {
  const observed = new Set<Category>();
  let callbackEntered = false;
  const traced: TenantDatabase = {
    close: () => database.close(),
    transaction<T>(
      tenantId: string,
      operation: (queries: TenantQueries) => Promise<T>,
      signal?: AbortSignal,
    ) {
      return database.transaction(
        tenantId,
        (queries) => {
          callbackEntered = true;
          return operation({
            async query<R extends QueryResultRow>(
              sql: string,
              values?: unknown[],
            ): Promise<QueryResult<R>> {
              try {
                return await queries.query<R>(sql, values);
              } catch (error) {
                observed.add(category(error));
                throw error;
              }
            },
          });
        },
        signal,
      );
    },
  };
  return {
    database: traced,
    async run<T>(accept: () => Promise<T>): Promise<T> {
      try {
        return await accept();
      } catch (error) {
        report(
          JSON.stringify({
            probe: 'concurrent-replay-query-observations',
            callbackEntered,
            observed: categories.filter((item) => observed.has(item)),
          }),
        );
        throw error;
      }
    },
  };
}
