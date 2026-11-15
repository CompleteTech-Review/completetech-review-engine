import { Agent, get, type RequestOptions, type Server } from 'node:http';

/** A proxy request can select only a path on the explicitly configured local service. */
export function localProxyRequest(rawPath: string, endpoint: string): RequestOptions | undefined {
  const configured = new URL(endpoint);
  if (
    configured.protocol !== 'http:' ||
    configured.hostname !== '127.0.0.1' ||
    !configured.port ||
    configured.username ||
    configured.password ||
    configured.pathname !== '/' ||
    configured.search ||
    configured.hash
  )
    throw new Error('Evidence proxy requires an explicit loopback endpoint');
  // Reject absolute-form and network-path requests instead of accepting caller authority.
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return undefined;
  const target = new URL(rawPath, configured);
  if (target.origin !== configured.origin || target.username || target.password || target.hash)
    return undefined;
  return {
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: Number(configured.port),
    path: target.pathname + target.search,
  };
}

/** Capability bytes never choose a socket destination, even when read from a CLI file. */
export function downloadFromOwnedServer(
  server: Server,
  capability: string,
): Promise<{ status: number; bytes: Buffer }> {
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    return Promise.reject(new Error('Evidence download server is not owned loopback'));
  }
  const target = new URL(capability);
  if (
    target.origin !== `http://127.0.0.1:${address.port}` ||
    target.username ||
    target.password ||
    target.hash ||
    target.pathname !== '/evidence/download'
  )
    return Promise.reject(new Error('Evidence capability does not target the owned server'));
  const agent = new Agent({ keepAlive: false });
  return new Promise<{ status: number; bytes: Buffer }>((resolve, reject) => {
    const incoming = get(
      {
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: address.port,
        path: target.pathname + target.search,
        agent,
        timeout: 10_000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let length = 0;
        response.on('data', (chunk: Buffer) => {
          length += chunk.byteLength;
          if (length > 4 * 1024 * 1024) response.destroy(new Error('Evidence fixture body limit'));
          else chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('end', () =>
          resolve({ status: response.statusCode ?? 0, bytes: Buffer.concat(chunks) }),
        );
      },
    );
    incoming.once('timeout', () => incoming.destroy(new Error('Evidence fixture HTTP timeout')));
    incoming.once('error', reject);
  }).finally(() => agent.destroy());
}
