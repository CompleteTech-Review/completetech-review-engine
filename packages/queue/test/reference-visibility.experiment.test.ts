import { randomUUID } from 'node:crypto';
import {
  ChangeMessageVisibilityCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';

// Separate diagnostic experiment, never part of the 1,000-offer acceptance result.
const enabled = process.env.CTR_REFERENCE_EXPERIMENTS === '1';
describe.skipIf(!enabled)('owned receipt visibility experiment', () => {
  it('distinguishes temporarily invisible messages from absent messages', async () => {
    const endpoint = process.env.CTR_SQS_TEST_ENDPOINT;
    if (!endpoint) throw new Error('Local SQS endpoint required');
    const fixturePath = new URL('./support/local-sqs.mjs', import.meta.url);
    const diagnosticPath = new URL('./support/reference-diagnostic-drain.mjs', import.meta.url);
    const fixture = (await import(fixturePath.href)) as {
      createOwnedLocalQueue(
        endpoint: string,
      ): Promise<{ queueUrl: string; close(): Promise<void> }>;
    };
    const diagnostic = (await import(diagnosticPath.href)) as {
      diagnosticDrain(
        endpoint: string,
        queueUrl: string,
      ): Promise<{ bodies: string[] | null; stats: { reason: string } }>;
    };
    const queue = await fixture.createOwnedLocalQueue(endpoint);
    const sdk = new SQSClient({
      endpoint,
      region: 'us-east-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      maxAttempts: 1,
      useQueueUrlAsEndpoint: false,
    });
    try {
      const ref = { version: 1, id: randomUUID() };
      await sdk.send(
        new SendMessageCommand({ QueueUrl: queue.queueUrl, MessageBody: JSON.stringify(ref) }),
      );
      const held = await sdk.send(
        new ReceiveMessageCommand({
          QueueUrl: queue.queueUrl,
          MaxNumberOfMessages: 1,
          WaitTimeSeconds: 0,
          VisibilityTimeout: 30,
        }),
      );
      const handle = held.Messages?.[0]?.ReceiptHandle;
      expect(handle).toBeTruthy();
      const hidden = await diagnostic.diagnosticDrain(endpoint, queue.queueUrl);
      expect(hidden.stats.reason).toBe('three_empty');
      expect(hidden.bodies).toEqual([]);
      await sdk.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: queue.queueUrl,
          ReceiptHandle: handle!,
          VisibilityTimeout: 0,
        }),
      );
      const visible = await diagnostic.diagnosticDrain(endpoint, queue.queueUrl);
      expect(visible.bodies).toEqual([JSON.stringify(ref)]);
    } finally {
      sdk.destroy();
      await queue.close();
    }
  }, 30_000);
});
