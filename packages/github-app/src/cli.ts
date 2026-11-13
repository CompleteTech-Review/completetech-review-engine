#!/usr/bin/env node
import { DeliveryError, listDeliveries } from './index.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'Usage: ctr-app-deliveries <review|planner>\nLists up to 300 delivery metadata records for a trusted local operator.\nSet CTR_REVIEW_APP_CLIENT_ID and CTR_REVIEW_APP_PRIVATE_KEY_PATH for review, or the corresponding CTR_PLANNER_APP_* variables for planner.\n',
    );
    return;
  }
  if (args.length !== 1 || (args[0] !== 'review' && args[0] !== 'planner'))
    throw new DeliveryError('configuration');
  process.stdout.write(`${JSON.stringify(await listDeliveries(args[0]))}\n`);
}
await main().catch((error: unknown) => {
  console.error(
    error instanceof DeliveryError ? error.message : 'Delivery listing failed: transport',
  );
  process.exitCode = 1;
});
