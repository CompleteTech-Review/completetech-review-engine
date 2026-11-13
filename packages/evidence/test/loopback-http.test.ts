import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { downloadFromOwnedServer, localProxyRequest } from './support/loopback-http.js';

const servers: Server[] = [];
async function listen() {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(200).end('owned response');
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture listen failed');
  return { server, requests, origin: `http://127.0.0.1:${address.port}` };
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

describe('evidence service fixture socket authority', () => {
  it.each(['http://remote.invalid/x', '//remote.invalid/x', '/\\remote.invalid/x', '/x#fragment'])(
    'rejects proxy authority or fragment from the caller (%s)',
    (path) => {
      expect(localProxyRequest(path, 'http://127.0.0.1:4566')).toBeUndefined();
    },
  );
  it('forwards a relative AWS path using a constant loopback socket destination', () => {
    expect(localProxyRequest('/bucket/key?version=1', 'http://127.0.0.1:4566')).toEqual({
      protocol: 'http:',
      hostname: '127.0.0.1',
      port: 4566,
      path: '/bucket/key?version=1',
    });
  });
  it.each([
    'https://127.0.0.1:4566',
    'http://remote.invalid:4566',
    'http://user@127.0.0.1:4566',
    'http://127.0.0.1:4566/path',
  ])('rejects an unsafe proxy operator endpoint (%s)', (endpoint) => {
    expect(() => localProxyRequest('/bucket', endpoint)).toThrow('loopback endpoint');
  });
  it('downloads from its owned server and retains the complete capability query', async () => {
    const owned = await listen();
    const result = await downloadFromOwnedServer(
      owned.server,
      owned.origin + '/evidence/download?cap=synthetic.signature',
    );
    expect(result.status).toBe(200);
    expect(result.bytes.toString()).toBe('owned response');
    expect(owned.requests).toEqual(['/evidence/download?cap=synthetic.signature']);
  });
  it('rejects another listening server without sending it the capability', async () => {
    const owned = await listen();
    const attacker = await listen();
    await expect(
      downloadFromOwnedServer(
        owned.server,
        attacker.origin + '/evidence/download?cap=private.signature',
      ),
    ).rejects.toThrow('owned server');
    expect(attacker.requests).toEqual([]);
    expect(owned.requests).toEqual([]);
  });
  it.each(['/unrelated?cap=secret', '/evidence/download?cap=secret#fragment'])(
    'rejects a capability outside the exact owned route (%s)',
    async (path) => {
      const owned = await listen();
      await expect(downloadFromOwnedServer(owned.server, owned.origin + path)).rejects.toThrow(
        'owned server',
      );
      expect(owned.requests).toEqual([]);
    },
  );
});
