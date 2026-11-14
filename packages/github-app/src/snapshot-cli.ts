#!/usr/bin/env node
import { createSnapshotClient, SnapshotError } from './index.js';
import { publishSnapshotArtifact, SnapshotArtifactError } from './snapshot-artifact.js';

const usage =
  'Usage: ctr-pr-snapshot <review|planner> <installation-id> <repository-id> <owner> <repository> <pull-number> <expected-head-sha> <private-output-directory>\n';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(usage);
    return;
  }
  if (args.length !== 8 || (args[0] !== 'review' && args[0] !== 'planner'))
    throw new SnapshotError('configuration');
  const positive = (value: string): number => {
    if (!/^[1-9][0-9]{0,15}$/.test(value)) throw new SnapshotError('configuration');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) throw new SnapshotError('configuration');
    return parsed;
  };
  const client = createSnapshotClient({
    app: args[0],
    installationId: positive(args[1]!),
    repositoryId: positive(args[2]!),
    owner: args[3]!,
    repo: args[4]!,
  });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const snapshot = await client.capture(
      { pullNumber: positive(args[5]!), expectedHeadSha: args[6]! },
      controller.signal,
    );
    const path = await publishSnapshotArtifact(snapshot, args[7]!, controller.signal);
    process.stdout.write(`${JSON.stringify({ path, contentHash: snapshot.contentHash })}\n`);
  } finally {
    client.close();
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

await main().catch((error: unknown) => {
  console.error(
    error instanceof SnapshotError || error instanceof SnapshotArtifactError
      ? error.message
      : 'Snapshot capture failed',
  );
  process.exitCode = 1;
});
