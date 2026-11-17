import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import {
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';

// Diagnostic equivalent of the owned fixture drain. Never accepts a remote endpoint.
export async function diagnosticDrain(endpoint, queueUrl) {
  const target = new URL(endpoint);
  const queue = new URL(queueUrl);
  if (
    target.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash ||
    queue.protocol !== 'http:' ||
    queue.username ||
    queue.password ||
    queue.search ||
    queue.hash ||
    queue.host !== target.host ||
    !/^\/[^/?#]+\/ctr-ingress-[a-f0-9-]{36}$/.test(queue.pathname)
  )
    throw new Error('Refusing non-owned diagnostic queue');
  const sdk = new SQSClient({
    endpoint,
    region: 'us-east-1',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    useQueueUrlAsEndpoint: false,
  });
  const started = performance.now();
  let signal;
  const bodies = [];
  let batches = 0;
  let empty = 0;
  let emptyTotal = 0;
  let reason;
  let attributes = null;
  try {
    // Counts are best effort; they do not establish completeness.
    try {
      const response = await sdk.send(
        new GetQueueAttributesCommand({
          QueueUrl: queueUrl,
          AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
        }),
        { abortSignal: globalThis.AbortSignal.timeout(1000) },
      );
      attributes = {
        visible:
          response.Attributes?.ApproximateNumberOfMessages === undefined
            ? null
            : Number(response.Attributes.ApproximateNumberOfMessages),
        inFlight:
          response.Attributes?.ApproximateNumberOfMessagesNotVisible === undefined
            ? null
            : Number(response.Attributes.ApproximateNumberOfMessagesNotVisible),
      };
    } catch {
      /* unavailable */
    }
    signal = globalThis.AbortSignal.timeout(10_000);
    while (batches < 256 && empty < 3) {
      const result = await sdk.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 0,
          VisibilityTimeout: 30,
        }),
        { abortSignal: signal },
      );
      batches++;
      const messages = result.Messages ?? [];
      if (messages.length === 0) {
        empty++;
        emptyTotal++;
        continue;
      }
      empty = 0;
      for (const message of messages) {
        if (bodies.length >= 2048) throw new Error('Owned queue receipt bound exceeded');
        bodies.push(
          typeof message.Body === 'string' && message.Body.length <= 160 ? message.Body : 'INVALID',
        );
        if (!message.ReceiptHandle) throw new Error('Owned queue receipt missing');
        await sdk.send(
          new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }),
          { abortSignal: signal },
        );
      }
    }
    reason = empty >= 3 ? 'three_empty' : 'batch_bound';
  } catch {
    reason = signal?.aborted ? 'deadline_or_abort' : 'operation_error';
  } finally {
    sdk.destroy();
  }
  return {
    bodies: reason === 'operation_error' || reason === 'deadline_or_abort' ? null : bodies,
    stats: {
      reason,
      batches,
      emptyTotal,
      messageCount: bodies.length,
      elapsedMs: performance.now() - started,
      attributes,
    },
  };
}
