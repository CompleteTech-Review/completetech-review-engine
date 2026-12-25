#!/usr/bin/env node
import { openInstallationControlDatabase } from '@ctr/db';
import type { LifecycleControlResult } from '@ctr/db';
import { captureConfiguredInstallationLifecycle } from '@ctr/github-app';
import {
  readInstallationConfiguration,
  readPrivateFile,
  readPrivateJson,
} from './configuration.js';
import { reconcileInstallation } from './runtime.js';
import { reconcileSignedInstallationWebhook } from './webhook.js';

const help =
  'Usage: ctr-installation-reconcile --config /private/config.json (--delivery <uuid> | --webhook-body /private/body --webhook-headers /private/headers.json)\n';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(help);
    return;
  }
  const signed =
    args.length === 6 && args[2] === '--webhook-body' && args[4] === '--webhook-headers';
  if (args[0] !== '--config' || (!signed && (args.length !== 4 || args[2] !== '--delivery'))) {
    process.stderr.write(help);
    process.exitCode = 2;
    return;
  }
  const configuration = await readInstallationConfiguration(args[1]!);
  if (signed !== (configuration.webhookSecretPath !== undefined))
    throw new Error('Invalid reconciliation mode');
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
    const acquire = (
      binding: Parameters<typeof captureConfiguredInstallationLifecycle>[0],
      signal: AbortSignal,
    ) =>
      captureConfiguredInstallationLifecycle(
        binding,
        {
          clientId: configuration.clientId,
          privateKeyPath: configuration.privateKeyPath,
        },
        signal,
      );
    if (configuration.webhookSecretPath !== undefined) {
      const headers = await readPrivateJson(args[5]!);
      const signature = headers['x-hub-signature-256'];
      const event = headers['x-github-event'];
      const deliveryId = headers['x-github-delivery'];
      if (
        typeof signature !== 'string' ||
        typeof event !== 'string' ||
        typeof deliveryId !== 'string' ||
        Object.keys(headers).length !== 3
      )
        throw new Error('Invalid delivery');
      const body = await readPrivateFile(args[3]!, 25_000_000);
      const secret = await readPrivateFile(configuration.webhookSecretPath, 4096);
      try {
        result = await reconcileSignedInstallationWebhook(
          control,
          acquire,
          configuration,
          {
            body,
            secret,
            signature,
            deliveryId,
            event,
          },
          lifetime.signal,
        );
      } finally {
        secret.fill(0);
      }
    } else {
      result = await reconcileInstallation(
        control,
        acquire,
        configuration,
        { deliveryId: args[3]! },
        lifetime.signal,
      );
    }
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
