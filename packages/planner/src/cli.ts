#!/usr/bin/env node
import { createPlannerStore, openTenantDatabase } from '@ctr/db';
import { parsePlannerConfiguration, readPlannerFile } from './configuration.js';
import { createPlannerProcessor } from './runtime.js';

const help =
  'Usage: ctr-planner --config /absolute/private.json process <outbox-uuid>\n' +
  '       ctr-planner --config /absolute/private.json preview <repository-uuid> <issue-number> /absolute/preview.json\n' +
  'Only comment dry runs are supported; configuration must set plannerWrites:false.\n';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(help);
    return;
  }
  if (
    args[0] !== '--config' ||
    typeof args[1] !== 'string' ||
    !((args[2] === 'process' && args.length === 4) || (args[2] === 'preview' && args.length === 6))
  )
    throw new Error('input');
  const config = parsePlannerConfiguration(await readPlannerFile(args[1], 16384, true));
  const database = openTenantDatabase({
    connectionString: config.databaseUrl,
    schema: config.databaseSchema,
  });
  const processor = createPlannerProcessor({
    allowedTenants: [config.tenantId],
    store: createPlannerStore(database),
    plannerWrites: false,
  });
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  try {
    if (args[2] === 'process') {
      const result = await processor.process(
        { tenantId: config.tenantId, referenceId: args[3]! },
        controller.signal,
      );
      process.stdout.write(JSON.stringify(result) + '\n');
      if (!result.ackable || controller.signal.aborted) process.exitCode = 1;
    } else {
      if (!/^[1-9][0-9]{0,9}$/.test(args[4]!)) throw new Error('input');
      const previewText = await readPlannerFile(args[5]!, 65536, false);
      const result = await processor.putPreview(
        {
          tenantId: config.tenantId,
          repositoryId: args[3]!,
          issueNumber: Number(args[4]),
          previewText,
        },
        controller.signal,
      );
      if (controller.signal.aborted) throw new Error('cancelled');
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  } finally {
    process.removeListener('SIGTERM', abort);
    process.removeListener('SIGINT', abort);
    await processor.close();
    await database.close();
  }
}

main().catch(() => {
  process.stderr.write('Planner operation unavailable\n');
  process.exitCode = 1;
});
