// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import axe from 'axe-core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowEditor from '../app/dashboard/[tenantId]/workflow-editor';

const tenant = '11111111-1111-1111-1111-111111111111';
const csrf = 'a'.repeat(43);
const identity = {
  userId: '1',
  login: 'user',
  csrf,
  snapshot: {
    deadline: performance.now() + 60_000,
    wallDeadline: Date.now() + 60_000,
    expiresAtMs: Date.now() + 60_000,
    repositories: [],
  },
};
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf };
const draft = '{bad';
const validDraft = '{"nodes":[]}';
const diagnostics = {
  valid: false,
  graphValid: true,
  complete: false,
  errors: [
    {
      code: 'missing_policy',
      path: ['nodes', '0', 'config', 'model'],
      message: 'Choose an approved model.',
    },
  ],
};
let host: HTMLDivElement;
let root: Root;
let source = draft;
let pending: Promise<Response> | undefined;
let resolvePending: ((response: Response) => void) | undefined;

beforeEach(() => {
  document.documentElement.lang = 'en';
  document.title = 'Workflow editor accessibility';
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.replaceChildren(host);
  root = createRoot(host);
  source = draft;
  pending = undefined;
  resolvePending = undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/auth/session')) return Response.json(session);
      return pending ?? Response.json(diagnostics);
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mount() {
  act(() => {
    root.render(
      <main>
        <h1>Workflow draft</h1>
        <WorkflowEditor
          tenantId={tenant}
          identity={identity}
          source={source}
          onSourceChange={(value) => {
            source = value;
            act(() => root.render(<Editor />));
          }}
          onInvalid={() => {}}
        />
      </main>,
    );
  });
}
function Editor() {
  return (
    <main>
      <h1>Workflow draft</h1>
      <WorkflowEditor
        tenantId={tenant}
        identity={identity}
        source={source}
        onSourceChange={(value) => {
          source = value;
          act(() => root.render(<Editor />));
        }}
        onInvalid={() => {}}
      />
    </main>
  );
}
async function audit() {
  const result = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations).toEqual([]);
}
async function validate() {
  await act(async () => {
    (host.querySelector('button') as HTMLButtonElement).click();
  });
}

it('audits invalid, pending, diagnostic, edited and corrected editor states', async () => {
  mount();
  const textarea = host.querySelector('textarea')!;
  const live = () => host.querySelector('#workflow-diagnostics')!;
  expect(textarea.getAttribute('aria-describedby')).toBe('workflow-diagnostics');
  expect(live().getAttribute('aria-live')).toBe('polite');
  await audit();

  await validate();
  expect(live().textContent).toContain('Enter valid JSON within the 256 KiB limit.');
  await audit();

  // Hold the endpoint response to inspect the pending state.
  pending = new Promise<Response>((resolve) => {
    resolvePending = resolve;
  });
  source = validDraft;
  await act(async () => root.render(<Editor />));
  // The draft is valid now, so validation remains pending until synthetic responses arrive.
  await act(async () => {
    (host.querySelector('button') as HTMLButtonElement).click();
    await Promise.resolve();
  });
  expect((host.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
  expect(host.textContent).toContain('Validating…');
  await audit();
  resolvePending?.(Response.json(diagnostics));
  pending = undefined;
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(live().textContent).toContain('nodes / 0 / config / model');
  expect(live().textContent).toContain('Choose an approved model.');
  expect(live().textContent).toContain(
    'Policy checks are incomplete; this draft is not certified.',
  );
  await audit();

  // Editing the draft clears the obsolete policy result before another validation.
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    const field = host.querySelector('textarea')!;
    setter.call(field, '{"nodes":[{"id":"fixed"}]}');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(live().textContent).toBe('');
  expect(host.textContent).not.toContain('Choose an approved model.');
  await audit();

  const corrected = {
    valid: true,
    graphValid: true,
    complete: false,
    errors: [],
  };
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) =>
    String(input).includes('/auth/session') ? Response.json(session) : Response.json(corrected),
  );
  await validate();
  expect(live().textContent).toContain('Graph checks passed.');
  expect(live().textContent).toContain(
    'Policy checks are incomplete; this draft is not certified.',
  );
  expect(live().textContent).not.toContain('Choose an approved model.');
  await audit();
});
