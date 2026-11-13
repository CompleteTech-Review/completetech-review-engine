import type { RequestListener } from 'node:http';
import type { EvidenceArtifactBinding } from '@ctr/db';
import { EvidenceRuntimeError, type EvidenceRuntime } from './runtime.js';

/** A fixed trusted operator profile authorizes one binding, never a user-selected tenant. */
export function createEvidenceDownloadHandler(
  runtime: EvidenceRuntime,
  authorized: EvidenceArtifactBinding,
  origin: string,
): RequestListener {
  const binding = { ...authorized };
  let active = 0;
  return (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.shouldKeepAlive = false;
    if (
      request.method !== 'GET' ||
      request.headers['transfer-encoding'] ||
      (request.headers['content-length'] && request.headers['content-length'] !== '0')
    ) {
      response.writeHead(405).end();
      return;
    }
    if (active >= 4) {
      response.writeHead(429).end();
      return;
    }
    active++;
    const controller = new AbortController();
    const disconnect = () => {
      if (!response.writableFinished) controller.abort();
    };
    request.once('aborted', disconnect);
    response.once('close', disconnect);
    const deadline = setTimeout(() => {
      controller.abort();
      response.destroy();
    }, 30_000);
    deadline.unref();
    void (async () => {
      let plaintext: Uint8Array | undefined;
      try {
        plaintext = await runtime.download(
          `${origin}${request.url ?? ''}`,
          binding,
          controller.signal,
        );
        if (!controller.signal.aborted && !response.destroyed) {
          response.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="evidence.json"',
          });
          // Node must own its own copy before the temporary plaintext is wiped.
          response.end(Buffer.from(plaintext));
        }
      } catch (error) {
        if (!response.destroyed && !response.headersSent) {
          response
            .writeHead(
              error instanceof EvidenceRuntimeError && error.reason === 'denied' ? 403 : 503,
            )
            .end();
        }
      } finally {
        plaintext?.fill(0);
        clearTimeout(deadline);
        request.off('aborted', disconnect);
        response.off('close', disconnect);
        active--;
      }
    })();
  };
}
