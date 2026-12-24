#!/usr/bin/env node
import { createPlannerStore, openTenantDatabase } from '@ctr/db';
import { parsePlannerConfiguration, readPlannerFile } from './configuration.js';
import { createPlannerProcessor, PlannerRuntimeError } from './runtime.js';
import { issueFormPatch } from './setup-form.js';

const help =
  'Usage: ctr-planner --config /absolute/private.json process <outbox-uuid>\n' +
  '       ctr-planner --config /absolute/private.json preview <repository-uuid> <issue-number> /absolute/preview.json\n' +
  '       ctr-planner --config /absolute/private.json register-round <repository-uuid> <issue-number> /absolute/round.json\n' +
  '       ctr-planner setup issue-form > /absolute/issue-form.patch\n' +
  'Choose an unused absolute patch path outside both checkouts. Run the next command in the target checkout.\n' +
  '  git apply --check /absolute/issue-form.patch && git apply /absolute/issue-form.patch\n' +
  'Review the new issue form before committing it.\n' +
  'The setup command runs offline. Configured comment operations require plannerWrites:false.\n';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(help);
    return;
  }
  if (args.length === 2 && args[0] === 'setup' && args[1] === 'issue-form') {
    process.stdout.write(issueFormPatch());
    return;
  }
  if (
    args[0] !== '--config' ||
    typeof args[1] !== 'string' ||
    !(
      (args[2] === 'process' && args.length === 4) ||
      ((args[2] === 'preview' || args[2] === 'register-round') && args.length === 6)
    )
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
      const source = await readPlannerFile(args[5]!, args[2] === 'preview' ? 65536 : 262144, false);
      const common = {
        tenantId: config.tenantId,
        repositoryId: args[3]!,
        issueNumber: Number(args[4]),
      };
      const result =
        args[2] === 'preview'
          ? await processor.putPreview({ ...common, previewText: source }, controller.signal)
          : await processor.registerInterviewRound(
              { ...common, roundText: source },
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

main().catch((error: unknown) => {
  process.stderr.write(
    error instanceof PlannerRuntimeError && error.reason === 'registration_conflict'
      ? 'Planner round registration conflicted with another change. Inspect the current comment and retry.\n'
      : 'Planner operation unavailable\n',
  );
  process.exitCode = 1;
});
