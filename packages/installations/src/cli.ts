#!/usr/bin/env node
import { openInstallationControlDatabase } from '@ctr/db';
import type { LifecycleControlResult } from '@ctr/db';
import { captureConfiguredInstallationLifecycle } from '@ctr/github-app';
import { readInstallationConfiguration } from './configuration.js';
import { reconcileInstallation } from './runtime.js';

const help = 'Usage: ctr-installation-reconcile --config /private/config.json --delivery <uuid>\n';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(help);
    return;
  }
  if (args.length !== 4 || args[0] !== '--config' || args[2] !== '--delivery') {
    process.stderr.write(help);
    process.exitCode = 2;
    return;
  }
  const configuration = await readInstallationConfiguration(args[1]!);
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  let control: ReturnType<typeof openInstallationControlDatabase> | undefined;
  let result: LifecycleControlResult;
  try {
    control = openInstallationControlDatabase({
      connectionString: configuration.databaseUrl,
      schema: configuration.schema,
      maxConnections: 1,
      transactionTimeoutMs: 6000,
    });
    result = await reconcileInstallation(
      control,
      (binding, signal) =>
        captureConfiguredInstallationLifecycle(
          binding,
          { clientId: configuration.clientId, privateKeyPath: configuration.privateKeyPath },
          signal,
        ),
      configuration,
      { deliveryId: args[3]! },
      lifetime.signal,
    );
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
    await control?.close();
  }
  if (lifetime.signal.aborted) throw new Error('Installation reconciliation unavailable');
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

try {
  await main();
} catch {
  process.stderr.write('Installation reconciliation unavailable\n');
  process.exitCode = 1;
}
