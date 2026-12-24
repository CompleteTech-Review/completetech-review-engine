import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openReferenceQueueRuntime } from './reference-queue-runtime.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function runQueueReference(
  supplied: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<void> {
  const args = [...supplied];
  if (args.length === 1 && args[0] === '--help') {
    console.info('Usage: queue:reference once|consume|cancel-before-start <reference-uuid>');
    console.info('Requires an explicit local-synthetic topology and BILLING_MODE=disabled.');
    return;
  }
  const command = args[0];
  if (!(
    ((command === 'once' || command === 'consume') && args.length === 1) ||
    (command === 'cancel-before-start' && args.length === 2 && UUID.test(args[1]!))
  ))
    throw new Error('Invalid local reference command');
  const runtime = await openReferenceQueueRuntime(
    environment,
    signal,
    command === 'cancel-before-start' ? 'cancel' : 'consume',
  );
  try {
    if (command === 'cancel-before-start') {
      const result = await runtime.cancelBeforeStart(args[1]!, signal);
      if (signal?.aborted) throw new Error('Local reference command cancelled');
      console.info(JSON.stringify(result));
      return;
    }
    do {
      const result = await runtime.pollOnce(signal);
      if (signal?.aborted) {
        if (result.kind === 'unavailable' && result.reason === 'acknowledgement_unknown')
          console.info(JSON.stringify({ kind: result.kind, reason: result.reason }));
        throw new Error('Local reference command cancelled');
      }
      if (result.kind !== 'idle' || command === 'once') console.info(JSON.stringify(result));
      // Fail health rather than silently lease unsupported planner/tenant work
      // repeatedly or label an unconfirmed handoff a success.
      if (result.kind === 'unavailable') throw new Error('Local reference handoff unavailable');
      if (command === 'once') return;
    } while (!signal?.aborted);
    throw new Error('Local reference command cancelled');
  } finally {
    await runtime.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stop = new AbortController();
  let exitCode = 1;
  const interrupt = () => {
    exitCode = 130;
    stop.abort();
  };
  const terminate = () => {
    exitCode = 143;
    stop.abort();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    await runQueueReference(process.argv.slice(2), process.env, stop.signal);
  } catch {
    console.error('Local reference queue unavailable');
    process.exitCode = exitCode;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  }
}
