import { parseSession } from './data';

type Identity = { userId: string; login: string; csrf: string };
type Issue = { code: string; path: string[]; message: string };
export type Validation = {
  valid: boolean;
  graphValid: boolean;
  complete: boolean;
  errors: Issue[];
};

export function parseDraft(source: string): unknown {
  if (new TextEncoder().encode(source).length > 256 * 1024) throw new Error('Draft is too large.');
  const value: unknown = JSON.parse(source);
  if (new TextEncoder().encode(JSON.stringify(value)).length > 256 * 1024)
    throw new Error('Draft is too large.');
  return value;
}

export async function validateDraft(
  tenant: string,
  identity: Identity,
  draft: unknown,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Validation> {
  const options = {
    cache: 'no-store' as const,
    credentials: 'same-origin' as const,
    redirect: 'error' as const,
    ...(signal ? { signal } : {}),
  };
  const confirmSession = async () => {
    const response = await fetcher(`/tenants/${tenant}/auth/session`, options);
    if (!response.ok) throw new Error('Session unavailable');
    const session = parseSession(await response.json(), tenant);
    if (
      !session ||
      session.user.id !== identity.userId ||
      session.user.login !== identity.login ||
      session.csrf !== identity.csrf
    )
      throw new Error('Session changed');
  };
  await confirmSession();
  const response = await fetcher('/workflow-versions/validate', {
    ...options,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tenant-id': tenant,
      'x-ctr-csrf': identity.csrf,
    },
    body: JSON.stringify(draft),
  });
  if (!response.ok) throw new Error('Validation unavailable');
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object') throw new Error('Invalid response');
  const value = result as Record<string, unknown>;
  if (
    typeof value.valid !== 'boolean' ||
    typeof value.graphValid !== 'boolean' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.errors) ||
    !value.errors.every((item: unknown) => {
      if (!item || typeof item !== 'object') return false;
      const issue = item as Record<string, unknown>;
      return (
        typeof issue.code === 'string' &&
        typeof issue.message === 'string' &&
        Array.isArray(issue.path) &&
        issue.path.every((part: unknown) => typeof part === 'string')
      );
    })
  )
    throw new Error('Invalid response');
  await confirmSession();
  return value as Validation;
}
