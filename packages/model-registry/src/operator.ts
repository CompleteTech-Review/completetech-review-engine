import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import {
  openTenantDatabase,
  createModelRegistryStore,
  openSubscriptionConnectorStore,
} from '@ctr/db';
import { enableSubscriptionConnector } from './subscription-operator.js';
import { runRegistryOperator } from './operator-command.js';
import { createAnthropicRegistryRuntime } from './anthropic-runtime.js';

const controller = new AbortController();
let signalExit: number | undefined;
const interrupt = () => {
  signalExit = 130;
  controller.abort();
};
const terminate = () => {
  signalExit = 143;
  controller.abort();
};
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);
let database: ReturnType<typeof openTenantDatabase> | undefined;
let subscriptionStore: ReturnType<typeof openSubscriptionConnectorStore> | undefined;
try {
  const [command, tenantId, path, extra] = process.argv.slice(2);
  const connectionString = process.env['REGISTRY_DATABASE_URL'];
  if (!command || !tenantId || !path || extra || !connectionString)
    throw new Error('invalid operator configuration');
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let bytes = 0;
  const content = Buffer.alloc(65_537);
  try {
    if (!(await file.stat()).isFile()) throw new Error('invalid operator input');
    while (bytes < content.length) {
      const read = await file.read(content, bytes, content.length - bytes, bytes);
      if (read.bytesRead === 0) break;
      bytes += read.bytesRead;
    }
  } finally {
    await file.close();
  }
  if (bytes > 65_536 || controller.signal.aborted) throw new Error('invalid operator input');
  const input: unknown = JSON.parse(content.subarray(0, bytes).toString('utf8'));
  const schema = process.env['REGISTRY_DATABASE_SCHEMA'];
  let result: unknown;
  if (command === 'enable-subscription') {
    subscriptionStore = openSubscriptionConnectorStore({
      connectionString,
      ...(schema === undefined ? {} : { schema }),
    });
    result = await enableSubscriptionConnector(
      subscriptionStore,
      tenantId,
      input,
      controller.signal,
    );
    const completedStore = subscriptionStore;
    subscriptionStore = undefined;
    await completedStore.close();
  } else {
    database = openTenantDatabase({
      connectionString,
      ...(schema === undefined ? {} : { schema }),
      maxConnections: 1,
    });
    const store = createModelRegistryStore(database);
    let managedRuntime;
    if (command === 'probe' || command === 'invoke') {
      const mode = process.env['REGISTRY_PROVIDER_MODE'] ?? 'mock';
      if (mode === 'anthropic')
        managedRuntime = createAnthropicRegistryRuntime(store, {
          contractVersion: process.env['REGISTRY_ANTHROPIC_CONTRACT_VERSION'] ?? '',
          contractSha256: process.env['REGISTRY_ANTHROPIC_CONTRACT_SHA256'] ?? '',
          credentialReference: process.env['REGISTRY_CREDENTIAL_REFERENCE'] ?? '',
          credentialFile: process.env['REGISTRY_CREDENTIAL_FILE'] ?? '',
        });
      else if (mode !== 'mock') throw new Error('invalid provider mode');
    }
    result = await runRegistryOperator(
      store,
      command,
      tenantId,
      input,
      controller.signal,
      managedRuntime,
    );
    const completedDatabase = database;
    database = undefined;
    await completedDatabase.close();
  }
  if (controller.signal.aborted) throw new Error('operator cancelled');
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch {
  process.stderr.write('Registry operator failed; no success is recorded.\n');
  process.exitCode = signalExit ?? 1;
} finally {
  try {
    await database?.close();
    await subscriptionStore?.close();
  } catch {
    process.stderr.write('Registry operator cleanup failed.\n');
    process.exitCode = signalExit ?? 1;
  }
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
  if (signalExit !== undefined) process.exitCode = signalExit;
}
