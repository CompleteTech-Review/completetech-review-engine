import process from 'node:process';
import { URL } from 'node:url';

// Test-only preload: the actual CLI still constructs the fixed production URL.
// Forward that exact host to the owned protocol fixture, never to the internet.
const origin = new URL(process.env.CTR_INSTALLATION_TEST_ORIGIN ?? '');
if (
  origin.protocol !== 'http:' ||
  origin.hostname !== '127.0.0.1' ||
  !origin.port ||
  origin.pathname !== '/'
) {
  throw new Error('Owned installation protocol unavailable');
}
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const source = new URL(input instanceof globalThis.Request ? input.url : String(input));
  if (source.origin !== 'https://api.github.com') throw new Error('Unexpected installation origin');
  return nativeFetch(new URL(source.pathname + source.search, origin), init);
};
