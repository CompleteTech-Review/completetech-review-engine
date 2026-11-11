import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  SQSClient,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import { QueueClient } from '../src/index.js';

const endpoint = process.env.CTR_SQS_TEST_ENDPOINT;
const suite = endpoint ? describe : describe.skip;
suite('local SQS contract', () => {
  let sdk: SQSClient;
  let source = '';
  let dlq = '';
  let client: QueueClient;
  const ref = { version: 1 as const, id: randomUUID() };
  const receive = () => client.receive({ maxMessages: 1, waitSeconds: 1, visibilitySeconds: 1 });
  async function eventually<T>(fn: () => Promise<T | undefined>): Promise<T> {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const value = await fn();
      if (value !== undefined) return value;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('Timed out waiting for local SQS');
  }
  beforeAll(async () => {
    const url = new URL(endpoint!);
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) ||
      url.port !== '4566' ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new Error('Refusing non-local SQS endpoint');
    sdk = new SQSClient({
      endpoint: url.toString(),
      region: 'us-east-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      maxAttempts: 2,
      useQueueUrlAsEndpoint: false,
    });
    const suffix = randomUUID();
    dlq = (await sdk.send(new CreateQueueCommand({ QueueName: `ctr-test-dlq-${suffix}` })))
      .QueueUrl!;
    const arn = (
      await sdk.send(new GetQueueAttributesCommand({ QueueUrl: dlq, AttributeNames: ['QueueArn'] }))
    ).Attributes?.QueueArn;
    source = (
      await sdk.send(
        new CreateQueueCommand({
          QueueName: `ctr-test-source-${suffix}`,
          Attributes: {
            RedrivePolicy: JSON.stringify({ deadLetterTargetArn: arn, maxReceiveCount: '2' }),
          },
        }),
      )
    ).QueueUrl!;
    client = new QueueClient(
      { queueUrl: source, region: 'us-east-1', timeoutMs: 5000, maxAttempts: 2 },
      sdk,
    );
  }, 30000);
  afterAll(async () => {
    if (source) await sdk.send(new DeleteQueueCommand({ QueueUrl: source }));
    if (dlq) await sdk.send(new DeleteQueueCommand({ QueueUrl: dlq }));
    sdk?.destroy();
  });
  it('survives client restart, changes visibility and deletes after processing', async () => {
    await client.send(ref);
    client = new QueueClient(
      { queueUrl: source, region: 'us-east-1', timeoutMs: 5000, maxAttempts: 2 },
      sdk,
    );
    const first = await eventually(async () => (await receive())[0]);
    expect(first.reference).toEqual(ref);
    await client.changeVisibility(first.receipt, 0);
    const again = await eventually(async () => (await receive())[0]);
    await client.delete(again.receipt);
    expect(await receive()).toEqual([]);
  }, 40000);
  it('moves poison to DLQ and redrives for recovery', async () => {
    await client.send(ref);
    const dead = new QueueClient(
      { queueUrl: dlq, region: 'us-east-1', timeoutMs: 5000, maxAttempts: 2 },
      sdk,
    );
    const poisoned = await eventually(async () => {
      await receive();
      const messages = await dead.receive({ maxMessages: 1, waitSeconds: 0, visibilitySeconds: 1 });
      return messages[0];
    });
    const arn = (
      await sdk.send(new GetQueueAttributesCommand({ QueueUrl: dlq, AttributeNames: ['QueueArn'] }))
    ).Attributes?.QueueArn;
    expect(poisoned.reference).toEqual(ref);
    await dead.changeVisibility(poisoned.receipt, 0);
    await sdk.send(new StartMessageMoveTaskCommand({ SourceArn: arn }));
    const recovered = await eventually(async () => (await receive())[0]);
    expect(recovered.reference).toEqual(ref);
    await client.delete(recovered.receipt);
  }, 60000);
});
