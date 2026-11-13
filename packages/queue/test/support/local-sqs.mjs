import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';

/** Owned synthetic queues only; rejects every non-loopback service endpoint. */
export async function createOwnedLocalQueue(endpoint) {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Refusing nonlocal queue fixture');
  const sdk = new SQSClient({
    endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    useQueueUrlAsEndpoint: false,
  });
  let queueUrl;
  try {
    queueUrl = (
      await sdk.send(new CreateQueueCommand({ QueueName: `ctr-ingress-${randomUUID()}` }))
    ).QueueUrl;
    const local = new URL(queueUrl);
    local.host = url.host;
    queueUrl = local.toString();
    return {
      queueUrl,
      async receive(max = 10) {
        const result = await sdk.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            MaxNumberOfMessages: max,
            WaitTimeSeconds: 0,
            VisibilityTimeout: 0,
          }),
        );
        return (result.Messages ?? []).map((m) => ({ body: m.Body, id: m.MessageId }));
      },
      async close() {
        try {
          await sdk.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
        } finally {
          sdk.destroy();
        }
      },
    };
  } catch (error) {
    sdk.destroy();
    throw error;
  }
}
