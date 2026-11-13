import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnvFile, parseConfig } from '@ctr/config';
import { buildIdentityApplication } from './identity-application.js';
import { loadIdentityConfiguration } from './identity-config.js';
import { createDurableIngress, durableIngressOptionsFromEnv } from './durable-ingress.js';

/** Accept a mounted bundle path only; secret values never belong in command arguments. */
export function identityBundleArgument(args: readonly string[]): string {
  if (args.length !== 2 || args[0] !== '--configuration' || !args[1])
    throw new Error('Identity server configuration required');
  return args[1];
}

async function serve(): Promise<void> {
  const bundlePath = identityBundleArgument(process.argv.slice(2));
  loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));
  const configuration = parseConfig();
  const identity = await loadIdentityConfiguration(bundlePath);
  const ingressOptions = durableIngressOptionsFromEnv(process.env);
  const durableIngress = ingressOptions ? createDurableIngress(ingressOptions) : undefined;
  let app: Awaited<ReturnType<typeof buildIdentityApplication>> | undefined;
  let shutdown: Promise<void> | undefined;
  let stop: (() => void) | undefined;
  const finished = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const close = (): void => {
    shutdown ??= (app ? app.close() : Promise.resolve()).finally(() => stop?.());
    // Attach rejection immediately; the owner below still observes and rejects it.
    void shutdown.catch(() => {});
  };
  try {
    app = await buildIdentityApplication(identity, {
      config: configuration,
      ...(durableIngress ? { durableIngress } : {}),
    });
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    await app.listen({ host: configuration.HOST, port: configuration.PORT });
    await finished;
    await shutdown;
  } finally {
    process.removeListener('SIGINT', close);
    process.removeListener('SIGTERM', close);
    if (app) await app.close();
    else await durableIngress?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await serve();
  } catch {
    // Bundle/PG/OAuth errors may contain credentials or private paths. No raw cause/log.
    process.stderr.write('Identity server unavailable\n');
    process.exitCode = 1;
  }
}
