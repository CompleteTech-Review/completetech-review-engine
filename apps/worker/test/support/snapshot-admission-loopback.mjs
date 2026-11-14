import { URL } from 'node:url';

export function safePath(url) {
  return (
    url.origin === 'https://api.github.com' &&
    !url.username &&
    !url.password &&
    !url.hash &&
    (url.pathname === '/app' ||
      /^\/app\/installations\/[1-9][0-9]*\/access_tokens$/.test(url.pathname) ||
      /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:pulls\/[1-9][0-9]*|git\/blobs\/[0-9a-f]{40}|compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40})$/.test(
        url.pathname,
      )) &&
    (url.search === '' || (url.pathname.includes('/compare/') && url.search === '?per_page=1'))
  );
}

export function createLoopbackFetch(productionFetch, origin) {
  // Only a local fixture listener may receive synthetic GitHub credentials.
  if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin)) {
    throw new Error('Invalid synthetic origin');
  }
  const target = new URL(origin);
  if (target.origin !== origin || target.port === '' || Number(target.port) > 65535) {
    throw new Error('Invalid synthetic origin');
  }
  return (input, options) => {
    const url = new URL(String(input));
    if (!safePath(url) || options?.redirect !== 'manual') {
      throw new Error('Unexpected synthetic route');
    }
    return productionFetch(new URL(url.pathname + url.search, target), options);
  };
}
