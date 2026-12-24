import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export async function proxyService(upstream: string, behavior: 'drop-once' | 'delay-first-eight') {
  const destination = new URL(upstream);
  if (
    destination.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(destination.hostname) ||
    destination.username ||
    destination.password ||
    destination.search ||
    destination.hash ||
    destination.pathname !== '/'
  )
    throw new Error('Owned queue proxy requires a loopback root endpoint');
  let first = true;
  let reached!: () => void;
  const sent = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const sockets = new Set<Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const stats = { successfulSends: 0, delayedResponses: 0, delayedResponseRecipientClosed: 0 };
  const server = createServer((request, response) => {
    // SQS JSON RPC uses POST /. Never resolve a client target against the upstream:
    // absolute-form or network-path targets must not select a different authority.
    if (request.method !== 'POST' || request.url !== '/') {
      response.writeHead(400, { Connection: 'close' });
      response.end();
      return;
    }
    const forwarded = httpRequest(
      destination,
      { method: 'POST', headers: { ...request.headers, host: destination.host } },
      (reply) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        reply.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4096) {
            reply.destroy();
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        reply.on('error', () => response.destroy());
        reply.on('end', () => {
          reached();
          const target = request.headers['x-amz-target'];
          const acceptedSend =
            typeof target === 'string' &&
            target.endsWith('.SendMessage') &&
            (reply.statusCode ?? 500) >= 200 &&
            (reply.statusCode ?? 500) < 300;
          if (acceptedSend) stats.successfulSends++;
          const deliver = () => {
            response.writeHead(reply.statusCode ?? 502, reply.headers);
            response.end(Buffer.concat(chunks));
          };
          if (behavior === 'drop-once' && first) {
            first = false;
            response.destroy();
            return;
          }
          if (behavior === 'delay-first-eight' && acceptedSend && stats.delayedResponses < 8) {
            stats.delayedResponses++;
            const timer = setTimeout(() => {
              timers.delete(timer);
              if (response.destroyed) stats.delayedResponseRecipientClosed++;
              else deliver();
            }, 2200);
            timers.add(timer);
            return;
          }
          deliver();
        });
      },
    );
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  server.maxConnections = 16;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.setTimeout(10_000, () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    sent,
    stats: () => ({ ...stats }),
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
