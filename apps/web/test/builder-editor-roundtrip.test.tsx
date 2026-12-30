// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkflowBuilder from '../app/dashboard/[tenantId]/workflow-builder';

const tenantId = '11111111-1111-1111-1111-111111111111';
const identity = {
  userId: '1',
  login: 'user',
  csrf: 'a'.repeat(43),
  snapshot: {
    deadline: performance.now() + 300_000,
    wallDeadline: Date.now() + 300_000,
    state: 'ready' as const,
    servedAtMs: 0,
    observedAtMs: 0,
    expiresAtMs: 100,
    repositories: [],
  },
};
const documentDraft = {
  schemaVersion: 1,
  key: 'review',
  version: 7,
  description: 'round trip',
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'check', type: 'agent', dependsOn: ['start'], config: { model: 'reviewer-v1' } },
    { id: 'finish', type: 'finish', dependsOn: ['check'], config: { report: true } },
  ],
};
const source = JSON.stringify(documentDraft);
const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function session(overrides: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      tenantId,
      user: { id: identity.userId, login: identity.login },
      csrf: identity.csrf,
      ...overrides,
    }),
  );
}
function validation(message: string) {
  return new Response(
    JSON.stringify({
      valid: false,
      graphValid: false,
      complete: true,
      errors: [{ code: 'invalid_document', path: ['nodes', '1'], message }],
    }),
  );
}
function Harness({ onInvalid = () => {} }: { onInvalid?: (state: 'unavailable') => void }) {
  const [draft, setDraft] = useState(source);
  return (
    <WorkflowBuilder
      tenantId={tenantId}
      identity={identity}
      source={draft}
      onSourceChange={setDraft}
      onInvalid={onInvalid}
    />
  );
}
async function click(selector: string) {
  await act(async () => {
    const button =
      selector === 'validate'
        ? [...container.querySelectorAll('button')].find((item) =>
            item.textContent?.includes('Validate draft'),
          )
        : (container.querySelector(selector) as HTMLButtonElement);
    (button as HTMLButtonElement).click();
  });
}
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
function submittedDrafts(fetcher: ReturnType<typeof vi.fn>) {
  return fetcher.mock.calls
    .filter(([url]) => url === '/workflow-versions/validate')
    .map(([, options]) => JSON.parse(options.body as string));
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementation((url: string) =>
        Promise.resolve(url.includes('/auth/session') ? session() : validation('checked')),
      ),
  );
});
afterEach(() => {
  act(() => root.render(null));
  vi.unstubAllGlobals();
});

it('submits the full controlled draft after button and drag reorders', async () => {
  act(() => root.render(<Harness />));
  await click('[aria-label="Move check up"]');
  const fetcher = vi.mocked(fetch);
  await click('validate');
  await settle();
  const movedByButton = {
    ...documentDraft,
    nodes: [documentDraft.nodes[1], documentDraft.nodes[0], documentDraft.nodes[2]],
  };
  expect(submittedDrafts(fetcher)).toEqual([movedByButton]);
  expect(container.textContent).toContain('checked');

  const items = container.querySelectorAll('li');
  const start = new Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(start, 'dataTransfer', { value: { effectAllowed: '' } });
  act(() => items[0]!.dispatchEvent(start));
  act(() => items[2]!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true })));
  await click('validate');
  await settle();
  const movedByDrag = {
    ...movedByButton,
    nodes: [movedByButton.nodes[1], movedByButton.nodes[2], movedByButton.nodes[0]],
  };
  expect(submittedDrafts(fetcher)).toEqual([movedByButton, movedByDrag]);
  expect(movedByDrag).toMatchObject({
    key: documentDraft.key,
    version: 7,
    description: 'round trip',
  });
  expect(movedByDrag.nodes).toEqual([
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'finish', type: 'finish', dependsOn: ['check'], config: { report: true } },
    { id: 'check', type: 'agent', dependsOn: ['start'], config: { model: 'reviewer-v1' } },
  ]);
});

it('keeps invalid JSON repairable and ignores diagnostics from a request started before a move', async () => {
  let resolveOld!: (response: Response) => void;
  let validationCalls = 0;
  const fetcher = vi.mocked(fetch);
  fetcher.mockImplementation((input) => {
    if (String(input).includes('/auth/session')) return Promise.resolve(session());
    validationCalls++;
    if (validationCalls === 1)
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    return Promise.resolve(validation('checked'));
  });
  act(() => root.render(<Harness />));
  const textarea = container.querySelector('textarea')!;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, '{bad');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('validate');
  expect(container.textContent).toContain('Enter valid JSON');
  expect(submittedDrafts(fetcher)).toEqual([]);

  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, source);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('validate');
  await settle();
  act(() =>
    (container.querySelector('[aria-label="Move finish up"]') as HTMLButtonElement).click(),
  );
  await click('validate');
  await settle();
  resolveOld(validation('stale diagnostics'));
  await settle();
  expect(container.textContent).toContain('checked');
  expect(container.textContent).not.toContain('stale diagnostics');
  expect(submittedDrafts(fetcher)).toEqual([
    documentDraft,
    {
      ...documentDraft,
      nodes: [documentDraft.nodes[0], documentDraft.nodes[2], documentDraft.nodes[1]],
    },
  ]);
});

it('reports a changed local session and discards its validation result', async () => {
  const onInvalid = vi.fn();
  const fetcher = vi.mocked(fetch);
  fetcher
    .mockResolvedValueOnce(session())
    .mockResolvedValueOnce(validation('must not render'))
    .mockResolvedValueOnce(session({ csrf: 'b'.repeat(43) }));
  act(() => root.render(<Harness onInvalid={onInvalid} />));
  await click('validate');
  await settle();
  expect(onInvalid).toHaveBeenCalledWith('unavailable');
  expect(container.textContent).not.toContain('must not render');
});
