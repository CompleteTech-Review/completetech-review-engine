import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ownedChild } from './support/owned-child.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('../../../fixtures/mock-pr.json', import.meta.url));

async function run(mode: string, collectorUrl?: string) {
  const { child, closed } = ownedChild(process.execPath, [cli, fixture], {
    env: {
      CTR_OBSERVABILITY_MODE: mode,
      ...(collectorUrl ? { CTR_OBSERVABILITY_COLLECTOR_URL: collectorUrl } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!child.stdout || !child.stderr) throw new Error('Expected child output pipes');
  let stdout = '',
    stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const result = await closed;
  if (result.error) throw result.error;
  return { code: result.code, stdout, stderr };
}

describe('built mock CLI runtime telemetry', () => {
  it('preserves dry-run output with telemetry disabled', async () => {
    const result = await run('disabled');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true, writes: 0 });
  });

  it('exports actual model/run observations without claiming first publication', async () => {
    const requests: { path: string; body: string }[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({ path: request.url!, body: Buffer.concat(chunks).toString('utf8') });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
    });
    onTestFinished(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }, 4000);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('collector did not bind');
    {
      const result = await run('local_reference', `http://127.0.0.1:${address.port}`);
      expect(result.code).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true, writes: 0 });
      const exported = JSON.stringify(requests);
      expect(exported).toContain('review.run');
      expect(exported).toContain('gen_ai.chat');
      expect(exported).toContain('ctr.review.runs');
      expect(exported).not.toContain('ctr.run_id');
      expect(exported).not.toContain('ctr.tenant_id');
      expect(exported).not.toContain('first_review');
      expect(exported).not.toContain('first_publication');
    }
  });

  it('keeps a successful dry run successful when a loopback collector refuses export', async () => {
    const result = await run('local_reference', 'http://127.0.0.1:1');
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true, writes: 0 });
    expect(result.stderr).toBe('Review telemetry export failed\n');
  });
});
