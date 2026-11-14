import { describe, expect, it } from 'vitest';
import { events, Operation } from '../src/transport.js';

async function framed(chunks: readonly Uint8Array[]) {
  const operation = new Operation(undefined, 5000);
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );
  try {
    const result = [];
    for await (const event of events(operation, response)) result.push(event);
    return result;
  } finally {
    operation.close();
  }
}

describe('bounded SSE framing boundaries', () => {
  it.each(['\n', '\r\n', '\r'])('accepts complete events ending in %j at EOF', async (ending) => {
    const bytes = Buffer.from(`event: ping${ending}data: {"type":"ping"}${ending}${ending}`);
    await expect(framed([bytes])).resolves.toEqual([{ event: 'ping', data: { type: 'ping' } }]);
  });

  it('handles every byte boundary across CRLF and multi-byte UTF-8', async () => {
    const bytes = Buffer.from('event: ping\r\ndata: {"type":"ping","label":"é🧪"}\r\n\r\n');
    await expect(framed([...bytes].map((byte) => Uint8Array.of(byte)))).resolves.toEqual([
      { event: 'ping', data: { type: 'ping', label: 'é🧪' } },
    ]);
  });

  it('joins multiline data with CR-only boundaries', async () => {
    await expect(
      framed([Buffer.from('event: ping\rdata: {\rdata: "type":"ping"}\r\r')]),
    ).resolves.toEqual([{ event: 'ping', data: { type: 'ping' } }]);
  });

  it.each([
    'event: ping\ndata: {"type":"ping"}',
    'event: ping\ndata: {"type":"ping"}\n',
    'event: ping\rdata: {"type":"ping"}\r',
  ])('rejects an event missing its final blank line: %j', async (text) => {
    await expect(framed([Buffer.from(text)])).rejects.toMatchObject({ kind: 'output_invalid' });
  });
});
