import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  DeleteMessageCommand,
  ChangeMessageVisibilityCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { encodeReference, QueueClient, type ReceiveResult } from '../src/index.js';
import {
  handoffDeadLetterAlert,
  MAX_DEAD_LETTER_BATCH_SIZE,
  type DeadLetterNotifier,
  type DeadLetterObservation,
  type DeadLetterReader,
} from '../src/dead-letter-alert-handoff.js';

const dlqOptions = {
  queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/test-dlq',
  region: 'us-east-1',
  timeoutMs: 6000,
  maxAttempts: 1,
};

const receiveOptions = {
  maxMessages: 10,
  waitSeconds: 0,
  visibilitySeconds: 30,
};

type FakeSqsMessage = {
  MessageId?: string;
  ReceiptHandle?: string;
  Body?: string;
};

function createStandInReader(messages: FakeSqsMessage[]) {
  const commands: unknown[] = [];
  const wireMessages = messages.map((message) =>
    message.Body === undefined
      ? message
      : {
          ...message,
          MD5OfBody: createHash('md5').update(message.Body).digest('hex'),
        },
  );
  const handle = vi.fn(async () => ({
    response: {
      statusCode: 200,
      headers: { 'content-type': 'application/x-amz-json-1.0' },
      body: Buffer.from(JSON.stringify({ Messages: wireMessages })),
    },
  }));
  const sdk = new SQSClient({
    region: dlqOptions.region,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    maxAttempts: 1,
    md5: false,
    requestHandler: { handle },
  });
  const originalSend = sdk.send.bind(sdk);
  const sendSpy = vi
    .spyOn(sdk, 'send')
    .mockImplementation((command: unknown, ...rest: unknown[]) => {
      commands.push(command);
      return (originalSend as (...args: unknown[]) => Promise<unknown>)(command, ...rest);
    });
  const queue = new QueueClient(dlqOptions, sdk);
  const reader: DeadLetterReader = {
    role: 'dead-letter',
    receive: (options, signal) => queue.receive(options, signal),
  };

  return {
    reader,
    commands,
    handle,
    sendSpy,
    close: () => sdk.destroy(),
  };
}

describe('handoffDeadLetterAlert', () => {
  it('alerts with bounded decoded count for valid references without forwarding bodies, IDs, or receipts', async () => {
    const canaryId = 'canary_ref_id_1';
    const canaryReceipt = 'canary-receipt-handle-1';
    const body = encodeReference({ version: 1, id: canaryId });
    const standIn = createStandInReader([
      { MessageId: 'canary-msg-1', ReceiptHandle: canaryReceipt, Body: body },
    ]);
    const notify = vi.fn<DeadLetterNotifier>();

    try {
      const result = await handoffDeadLetterAlert({
        reader: standIn.reader,
        notify,
        receive: receiveOptions,
      });

      expect(result).toEqual({
        status: 'alerted',
        observation: {
          observedCount: 1,
          decodedCount: 1,
          rejectedCount: 0,
          missingReceiptCount: 0,
        },
      });
      expect(notify).toHaveBeenCalledOnce();
      const observed = notify.mock.calls[0]?.[0];
      expect(Object.isFrozen(observed)).toBe(true);
      expect(JSON.stringify(result)).not.toContain('canary');
      expect(JSON.stringify(observed)).not.toContain('canary');
      expect(Object.keys(observed ?? {}).sort()).toEqual([
        'decodedCount',
        'missingReceiptCount',
        'observedCount',
        'rejectedCount',
      ]);

      expect(standIn.commands).toHaveLength(1);
      expect(standIn.commands[0]).toBeInstanceOf(ReceiveMessageCommand);
      expect(standIn.commands.some((cmd) => cmd instanceof DeleteMessageCommand)).toBe(false);
      expect(standIn.commands.some((cmd) => cmd instanceof SendMessageCommand)).toBe(false);
      expect(standIn.commands.some((cmd) => cmd instanceof ChangeMessageVisibilityCommand)).toBe(
        false,
      );
    } finally {
      standIn.close();
    }
  });

  it('counts malformed and empty-body poison entries including missing receipts', async () => {
    const standIn = createStandInReader([
      {
        MessageId: 'canary-msg-malformed',
        ReceiptHandle: 'canary-receipt-malformed',
        Body: '{"poison":"canary-body-secret"}',
      },
      {
        MessageId: 'canary-msg-no-body',
        ReceiptHandle: 'canary-receipt-no-body',
      },
      {
        MessageId: 'canary-msg-no-receipt',
        Body: '{"poison":"canary-body-missing-receipt"}',
      },
    ]);
    const notify = vi.fn<DeadLetterNotifier>();

    try {
      const result = await handoffDeadLetterAlert({
        reader: standIn.reader,
        notify,
        receive: receiveOptions,
      });

      expect(result).toEqual({
        status: 'alerted',
        observation: {
          observedCount: 3,
          decodedCount: 0,
          rejectedCount: 3,
          missingReceiptCount: 1,
        },
      });
      expect(notify).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain('canary');
      expect(JSON.stringify(notify.mock.calls[0]?.[0])).not.toContain('canary');
    } finally {
      standIn.close();
    }
  });

  it('counts both decoded references and rejected entries in mixed batches', async () => {
    const standIn = createStandInReader([
      {
        MessageId: 'canary-msg-good',
        ReceiptHandle: 'canary-receipt-good',
        Body: encodeReference({ version: 1, id: 'canary_good_ref' }),
      },
      {
        MessageId: 'canary-msg-bad',
        ReceiptHandle: 'canary-receipt-bad',
        Body: 'not-json-canary-payload',
      },
      {
        MessageId: 'canary-msg-missing-both',
      },
    ]);
    const notify = vi.fn<DeadLetterNotifier>();

    try {
      const result = await handoffDeadLetterAlert({
        reader: standIn.reader,
        notify,
        receive: receiveOptions,
      });

      expect(result).toEqual({
        status: 'alerted',
        observation: {
          observedCount: 3,
          decodedCount: 1,
          rejectedCount: 2,
          missingReceiptCount: 1,
        },
      });
      expect(notify).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain('canary');
    } finally {
      standIn.close();
    }
  });

  it('reports empty polls without invoking the notifier', async () => {
    const standIn = createStandInReader([]);
    const notify = vi.fn<DeadLetterNotifier>();

    try {
      const result = await handoffDeadLetterAlert({
        reader: standIn.reader,
        notify,
        receive: receiveOptions,
      });

      expect(result).toEqual({
        status: 'empty',
        observation: {
          observedCount: 0,
          decodedCount: 0,
          rejectedCount: 0,
          missingReceiptCount: 0,
        },
      });
      expect(notify).not.toHaveBeenCalled();
    } finally {
      standIn.close();
    }
  });

  it('distinguishes a failed read containing canary text from an empty poll and skips notification', async () => {
    const canaryError = 'canary-read-failure-secret-token';
    const handle = vi.fn(async () => {
      throw new Error(canaryError);
    });
    const sdk = new SQSClient({
      region: dlqOptions.region,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      maxAttempts: 1,
      requestHandler: { handle },
    });
    const queue = new QueueClient(dlqOptions, sdk);
    const reader: DeadLetterReader = {
      role: 'dead-letter',
      receive: (options, signal) => queue.receive(options, signal),
    };
    const notify = vi.fn<DeadLetterNotifier>();

    try {
      const result = await handoffDeadLetterAlert({
        reader,
        notify,
        receive: receiveOptions,
      });

      expect(result).toEqual({ status: 'read_failed', reason: 'reader_error' });
      expect(result.status).not.toBe('empty');
      expect(notify).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain(canaryError);
    } finally {
      sdk.destroy();
    }
  });

  it('distinguishes a failed notification containing canary text from a delivered alert', async () => {
    const canaryError = 'canary-notify-failure-secret-token';
    const standIn = createStandInReader([
      {
        MessageId: 'canary-msg-1',
        ReceiptHandle: 'canary-receipt-1',
        Body: encodeReference({ version: 1, id: 'canary_id_1' }),
      },
    ]);
    const notify = vi.fn<DeadLetterNotifier>(async () => {
      throw new Error(canaryError);
    });

    try {
      const result = await handoffDeadLetterAlert({
        reader: standIn.reader,
        notify,
        receive: receiveOptions,
      });

      const expectedObservation: DeadLetterObservation = {
        observedCount: 1,
        decodedCount: 1,
        rejectedCount: 0,
        missingReceiptCount: 0,
      };
      expect(result).toEqual({
        status: 'notify_failed',
        reason: 'notifier_error',
        observation: expectedObservation,
      });
      expect(notify).toHaveBeenCalledOnce();
      expect(JSON.stringify(result)).not.toContain('canary');
    } finally {
      standIn.close();
    }
  });

  it('catches synchronous notifier throws containing canary text', async () => {
    const canaryError = 'canary-sync-notify-failure';
    const reader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => ({
        deliveries: [],
        rejected: [{ receipt: 'canary-receipt' }],
      }),
    };
    const notify: DeadLetterNotifier = () => {
      throw new Error(canaryError);
    };

    const result = await handoffDeadLetterAlert({
      reader,
      notify,
      receive: receiveOptions,
    });

    expect(result).toEqual({
      status: 'notify_failed',
      reason: 'notifier_error',
      observation: {
        observedCount: 1,
        decodedCount: 0,
        rejectedCount: 1,
        missingReceiptCount: 0,
      },
    });
    expect(JSON.stringify(result)).not.toContain('canary');
  });

  it('rejects readers without an explicit dead-letter designation and invalid receive bounds', async () => {
    const notify = vi.fn<DeadLetterNotifier>();
    const undesignated = {
      receive: async (): Promise<ReceiveResult> => ({ deliveries: [], rejected: [] }),
    } as unknown as DeadLetterReader;

    await expect(
      handoffDeadLetterAlert({ reader: undesignated, notify, receive: receiveOptions }),
    ).rejects.toThrow('Invalid dead-letter alert handoff configuration');

    const validReader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => ({ deliveries: [], rejected: [] }),
    };

    for (const badReceive of [
      { maxMessages: 0, waitSeconds: 0, visibilitySeconds: 30 },
      { maxMessages: MAX_DEAD_LETTER_BATCH_SIZE + 1, waitSeconds: 0, visibilitySeconds: 30 },
      { maxMessages: 1, waitSeconds: 21, visibilitySeconds: 30 },
      { maxMessages: 1, waitSeconds: 0, visibilitySeconds: 43201 },
    ]) {
      await expect(
        handoffDeadLetterAlert({ reader: validReader, notify, receive: badReceive }),
      ).rejects.toThrow('Invalid dead-letter alert handoff configuration');
    }

    expect(notify).not.toHaveBeenCalled();
  });

  it('fails the read when an injected reader returns an oversized or malformed result', async () => {
    const notify = vi.fn<DeadLetterNotifier>();
    const oversizedReader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => ({
        deliveries: [],
        rejected: Array.from({ length: 3 }, () => ({})),
      }),
    };

    const oversizedResult = await handoffDeadLetterAlert({
      reader: oversizedReader,
      notify,
      receive: { maxMessages: 2, waitSeconds: 0, visibilitySeconds: 30 },
    });
    expect(oversizedResult).toEqual({ status: 'read_failed', reason: 'invalid_response' });

    const malformedReader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => ({ deliveries: 'canary' }) as unknown as ReceiveResult,
    };
    const malformedResult = await handoffDeadLetterAlert({
      reader: malformedReader,
      notify,
      receive: receiveOptions,
    });
    expect(malformedResult).toEqual({ status: 'read_failed', reason: 'invalid_response' });
    expect(JSON.stringify(malformedResult)).not.toContain('canary');
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports aborted read without calling the reader or notifier when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();

    const receive = vi.fn(async (): Promise<ReceiveResult> => ({ deliveries: [], rejected: [] }));
    const notify = vi.fn<DeadLetterNotifier>();
    const reader: DeadLetterReader = { role: 'dead-letter', receive };

    const result = await handoffDeadLetterAlert(
      { reader, notify, receive: receiveOptions },
      controller.signal,
    );

    expect(result).toEqual({ status: 'read_failed', reason: 'aborted' });
    expect(receive).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports aborted read without notifying if cancelled while receive is pending', async () => {
    const controller = new AbortController();
    const notify = vi.fn<DeadLetterNotifier>();
    const reader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => {
        controller.abort();
        return { deliveries: [], rejected: [{ receipt: 'canary-receipt' }] };
      },
    };

    const result = await handoffDeadLetterAlert(
      { reader, notify, receive: receiveOptions },
      controller.signal,
    );

    expect(result).toEqual({ status: 'read_failed', reason: 'aborted' });
    expect(notify).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('canary');
  });

  it('reports aborted notification if cancelled during notifier execution', async () => {
    const controller = new AbortController();
    const reader: DeadLetterReader = {
      role: 'dead-letter',
      receive: async () => ({ deliveries: [], rejected: [{}] }),
    };
    const notify: DeadLetterNotifier = async () => {
      controller.abort();
      throw new Error('canary-abort-during-notify');
    };

    const result = await handoffDeadLetterAlert(
      { reader, notify, receive: receiveOptions },
      controller.signal,
    );

    expect(result).toEqual({
      status: 'notify_failed',
      reason: 'aborted',
      observation: {
        observedCount: 1,
        decodedCount: 0,
        rejectedCount: 1,
        missingReceiptCount: 1,
      },
    });
    expect(JSON.stringify(result)).not.toContain('canary');
  });
});
