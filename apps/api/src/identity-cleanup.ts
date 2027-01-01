import { pathToFileURL } from 'node:url';
import { openIdentitySessionStore } from '@ctr/db';
import { loadIdentityConfiguration } from './identity-config.js';

/** Operator inputs select one tenant and one bounded batch; credentials stay in the bundle. */
export function identityCleanupArguments(args: readonly string[]): {
  configuration: string;
  tenant: string;
  limit: number;
} {
  if (
    args.length !== 6 ||
    args[0] !== '--configuration' ||
    !args[1] ||
    args[2] !== '--tenant' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(args[3] ?? '') ||
    args[4] !== '--limit' ||
    !/^(?:[1-9]|[1-9][0-9]|100)$/.test(args[5] ?? '')
  )
    throw new Error('Identity cleanup unavailable');
  return { configuration: args[1], tenant: args[3]!, limit: Number(args[5]) };
}

async function run(): Promise<void> {
  const input = identityCleanupArguments(process.argv.slice(2));
  const configuration = await loadIdentityConfiguration(input.configuration);
  const store = openIdentitySessionStore({
    connectionString: configuration.database.identityUrl,
    schema: configuration.database.schema,
    includeRouting: configuration.database.includeRouting === true,
    includePullRequestNumber: configuration.database.includePullRequestNumber === true,
    appNamespace: configuration.github.namespace,
    githubAppId: configuration.github.appId,
  });
  let result: { sessions: number; states: number };
  try {
    result = await store.cleanupExpired(input.tenant, input.limit, AbortSignal.timeout(5000));
  } finally {
    await store.close();
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run();
  } catch {
    process.stderr.write('Identity cleanup unavailable\n');
    process.exitCode = 1;
  }
}
