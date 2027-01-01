// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import WorkflowEditor from '../app/dashboard/[tenantId]/workflow-editor';

const tenantId = '11111111-1111-1111-1111-111111111111';
const identity = {
  userId: '1',
  login: 'user',
  csrf: 'a'.repeat(43),
  snapshot: {
    deadline: Number.POSITIVE_INFINITY,
    wallDeadline: Number.POSITIVE_INFINITY,
    expiresAtMs: Number.MAX_SAFE_INTEGER,
    repositories: [],
  },
};
const session = {
  tenantId,
  user: { id: identity.userId, login: identity.login },
  csrf: identity.csrf,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
const diagnostic = (path: string, message: string) => ({
  valid: false,
  graphValid: false,
  complete: true,
  errors: [{ code: 'invalid_document', path: [path], message }],
});

let container: HTMLDivElement;
let root: Root;
let requests: ReturnType<typeof deferred<Response>>[];
const fetcher = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
  if (String(input) !== '/workflow-versions/validate')
    return Promise.resolve(new Response(JSON.stringify(session)));
  const request = deferred<Response>();
  requests.push(request);
  return request.promise;
});

function view(source: string, onSourceChange: (value: string) => void = () => {}) {
  return (
    <WorkflowEditor
      tenantId={tenantId}
      identity={identity}
      source={source}
      onSourceChange={onSourceChange}
      onInvalid={() => {}}
    />
  );
}
async function render(source: string, onSourceChange?: (value: string) => void) {
  await act(async () => root.render(view(source, onSourceChange)));
}
async function validate() {
  await act(async () => {
    (container.querySelector('button') as HTMLButtonElement).click();
  });
}
async function resolveRequest(index: number, body: unknown) {
  await act(async () => {
    requests[index]!.resolve(new Response(JSON.stringify(body)));
    await Promise.resolve();
  });
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  requests = [];
  fetcher.mockClear();
  vi.unstubAllGlobals();
});

it('binds pending and completed validation output to each controlled draft value', async () => {
  requests = [];
  vi.stubGlobal('fetch', fetcher);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);

  const original = '{"nodes":[{"id":"original"}]}';
  const replacement = '{"nodes":[{"id":"replacement"}]}';
  await render(original);
  await validate();
  expect(container.textContent).toContain('Draft preview');

  await render(replacement);
  expect(container.textContent).not.toContain('Draft preview');
  expect(container.textContent).not.toContain('Validating');
  await validate();
  const validationCalls = fetcher.mock.calls.filter(
    ([url]) => String(url) === '/workflow-versions/validate',
  );
  expect(JSON.parse(validationCalls[1]![1]?.body as string)).toEqual(JSON.parse(replacement));

  await resolveRequest(1, diagnostic('replacement.path', 'replacement finding'));
  expect(container.textContent).toContain('replacement finding');
  expect(container.textContent).toContain('replacement.path');

  await resolveRequest(0, diagnostic('models.fast', 'model unavailable: old reason'));
  expect(container.textContent).toContain('replacement finding');
  expect(container.textContent).not.toContain('old reason');

  await render('{malformed');
  expect(container.textContent).not.toContain('replacement finding');
  expect(container.textContent).not.toContain('Draft preview');
  await validate();
  expect(container.textContent).toContain('Enter valid JSON within the 256 KiB limit.');
  expect(requests).toHaveLength(2);
});

it('invalidates when a parent switches back to prior text and on ordinary typing', async () => {
  requests = [];
  vi.stubGlobal('fetch', fetcher);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const original = '{"version":1}';
  const changed = '{"version":2}';

  await render(original);
  await validate();
  await resolveRequest(0, {
    valid: true,
    graphValid: true,
    complete: true,
    errors: [],
  });
  expect(container.textContent).toContain('Graph checks passed.');
  await render(changed);
  expect(container.textContent).not.toContain('Graph checks passed.');
  await render(original);
  await validate();
  await render(changed);
  await render(original);
  expect(container.textContent).not.toContain('Draft preview');
  await resolveRequest(1, diagnostic('stale', 'stale success payload'));
  expect(container.textContent).not.toContain('stale success payload');

  const onSourceChange = vi.fn();
  await render(original, onSourceChange);
  await validate();
  const textarea = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      changed,
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onSourceChange).toHaveBeenCalledWith(changed);
  expect(container.textContent).not.toContain('Draft preview');
  await resolveRequest(2, diagnostic('models.old', 'model unavailable: stale reason'));
  expect(container.textContent).not.toContain('stale reason');
});
