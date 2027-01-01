// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkflowBuilder from '../app/dashboard/[tenantId]/workflow-builder';
import WorkflowEditor from '../app/dashboard/[tenantId]/workflow-editor';
import type { Validation } from '../app/dashboard/[tenantId]/workflow-data';

const tenantId = '11111111-1111-1111-1111-111111111111';
const csrf = 'a'.repeat(43);
const sessionBody = { tenantId, user: { id: '1', login: 'reviewer' }, csrf };

const makeIdentity = () => ({
  userId: '1',
  login: 'reviewer',
  csrf,
  snapshot: {
    deadline: performance.now() + 60_000,
    wallDeadline: Date.now() + 60_000,
    expiresAtMs: Date.now() + 60_000,
    repositories: [],
  },
});

const workflowObject = {
  schemaVersion: 1,
  key: 'turnover-check',
  version: 2,
  nodes: [
    {
      id: 'intake',
      type: 'trigger',
      dependsOn: [],
      config: {
        event: 'pull_request',
        filters: { draft: false, branches: ['main'] },
      },
    },
    {
      id: 'review',
      type: 'agent',
      dependsOn: ['intake'],
      model: 'model-alias/primary',
      config: {
        limits: { maxTurns: 3, timeoutSeconds: 120 },
        rubric: { categories: ['security', 'correctness'], strict: true },
      },
    },
    {
      id: 'verify',
      type: 'agent',
      dependsOn: ['review'],
      model: 'model-alias/secondary',
      config: {
        retry: { attempts: 2, backoffMs: 500 },
        evidence: { requireCitations: true },
      },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['verify'],
      config: { publishMode: 'dry_run' },
    },
  ],
};

const initialSource = JSON.stringify(workflowObject, null, 2);

const reorderedObject = {
  ...workflowObject,
  nodes: [
    workflowObject.nodes[0]!,
    workflowObject.nodes[2]!,
    workflowObject.nodes[1]!,
    workflowObject.nodes[3]!,
  ],
};

const reorderedSource = JSON.stringify(reorderedObject, null, 2);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeValidation(marker: string): Validation {
  return {
    valid: false,
    graphValid: true,
    complete: false,
    errors: [
      {
        code: 'policy_unavailable',
        path: ['nodes', '1', 'model'],
        message: marker,
      },
    ],
  };
}

interface PendingValidateCall {
  body: string;
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
  deferred: Deferred<Response>;
}

function createControlledFetch() {
  const validateCalls: PendingValidateCall[] = [];
  const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === `/tenants/${tenantId}/auth/session`) {
      return Promise.resolve(jsonResponse(sessionBody));
    }
    if (url === '/workflow-versions/validate') {
      const deferred = createDeferred<Response>();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      validateCalls.push({
        body: typeof init?.body === 'string' ? init.body : '',
        headers,
        signal: init?.signal ?? undefined,
        deferred,
      });
      return deferred.promise;
    }
    return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
  });
  return { fetchSpy, validateCalls };
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function BuilderFixture({
  initial,
  onInvalid = () => {},
}: {
  initial: string;
  onInvalid?: (state: 'unavailable') => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [identity] = useState(makeIdentity);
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

function EditorFixture({
  initial,
  onInvalid = () => {},
}: {
  initial: string;
  onInvalid?: (state: 'unavailable') => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [identity] = useState(makeIdentity);
  return (
    <WorkflowEditor
      tenantId={tenantId}
      identity={identity}
      source={draft}
      onSourceChange={setDraft}
      onInvalid={onInvalid}
    />
  );
}

async function flushMicrotasks(turns = 5) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('unmounted WorkflowBuilder with real WorkflowEditor validation turnover', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.render(null));
    container.remove();
    vi.unstubAllGlobals();
  });

  it('drops stale validation responses when reordered via button and matches direct editor submission', async () => {
    const builderFetch = createControlledFetch();
    vi.stubGlobal('fetch', builderFetch.fetchSpy);

    act(() => {
      root.render(<BuilderFixture initial={initialSource} />);
    });

    const getValidateButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        (btn) => btn.textContent === 'Validate draft' || btn.textContent === 'Validating…',
      )!;

    // Start validating the original well-formed JSON workflow.
    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(builderFetch.validateCalls).toHaveLength(1);
    const firstCall = builderFetch.validateCalls[0]!;
    expect(firstCall.signal?.aborted).toBe(false);
    expect(JSON.parse(firstCall.body)).toEqual(workflowObject);
    expect(getValidateButton().disabled).toBe(true);

    // Reorder while the first validation request is still pending.
    act(() => {
      (container.querySelector('[aria-label="Move verify up"]') as HTMLButtonElement).click();
    });

    expect(firstCall.signal?.aborted).toBe(true);
    expect(container.textContent).toContain('Moved verify to position 2.');
    // Remounted WorkflowEditor resets pending/preview/diagnostics state.
    expect(container.querySelector('#workflow-diagnostics')?.textContent).toBe('');
    expect(container.querySelector('pre')).toBeNull();
    expect(getValidateButton().disabled).toBe(false);

    // Validate the newly reordered source.
    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(builderFetch.validateCalls).toHaveLength(2);
    const secondCall = builderFetch.validateCalls[1]!;
    expect(secondCall.signal?.aborted).toBe(false);
    expect(JSON.parse(secondCall.body)).toEqual(reorderedObject);

    // Resolve the NEW validation response first.
    await act(async () => {
      secondCall.deferred.resolve(
        jsonResponse(makeValidation('Current diagnostic for reordered draft')),
      );
      await flushMicrotasks();
    });

    expect(container.querySelector('#workflow-diagnostics')?.textContent).toContain(
      'Current diagnostic for reordered draft',
    );
    expect(container.querySelector('pre')?.textContent).toBe(reorderedSource);

    // Now resolve the OLD (stale) validation response after the new one.
    await act(async () => {
      firstCall.deferred.resolve(jsonResponse(makeValidation('Stale diagnostic from old draft')));
      await flushMicrotasks();
    });

    // Only the current diagnostics and preview must remain.
    const diagnosticsText = container.querySelector('#workflow-diagnostics')?.textContent ?? '';
    expect(diagnosticsText).toContain('Current diagnostic for reordered draft');
    expect(diagnosticsText).not.toContain('Stale diagnostic from old draft');
    expect(container.querySelector('pre')?.textContent).toBe(reorderedSource);

    // Compare submitted JSON against the same reorder made directly in WorkflowEditor.
    const editorFetch = createControlledFetch();
    vi.stubGlobal('fetch', editorFetch.fetchSpy);

    act(() => {
      root.render(<EditorFixture initial={initialSource} />);
    });

    act(() => {
      const textarea = container.querySelector('#workflow-draft') as HTMLTextAreaElement;
      setTextareaValue(textarea, reorderedSource);
    });

    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(editorFetch.validateCalls).toHaveLength(1);
    const editorCall = editorFetch.validateCalls[0]!;
    expect(secondCall.body).toBe(editorCall.body);
    expect(secondCall.headers).toEqual({
      'content-type': 'application/json',
      'x-tenant-id': tenantId,
      'x-ctr-csrf': csrf,
    });
    expect(editorCall.headers).toEqual(secondCall.headers);

    // Dependencies, model references, and nested config survive intact.
    const submitted = JSON.parse(secondCall.body) as typeof reorderedObject;
    expect(submitted.nodes.map((node) => ({ id: node.id, dependsOn: node.dependsOn }))).toEqual([
      { id: 'intake', dependsOn: [] },
      { id: 'verify', dependsOn: ['review'] },
      { id: 'review', dependsOn: ['intake'] },
      { id: 'finish', dependsOn: ['verify'] },
    ]);
    expect(submitted.nodes.find((n) => n.id === 'review')?.model).toBe('model-alias/primary');
    expect(submitted.nodes.find((n) => n.id === 'verify')?.model).toBe('model-alias/secondary');
    expect(submitted.nodes.find((n) => n.id === 'review')?.config).toEqual(
      workflowObject.nodes[1]!.config,
    );
    expect(submitted.nodes.find((n) => n.id === 'verify')?.config).toEqual(
      workflowObject.nodes[2]!.config,
    );
    expect(submitted.nodes.find((n) => n.id === 'intake')?.config).toEqual(
      workflowObject.nodes[0]!.config,
    );
  });

  it('drops stale validation responses when reordered via drag and drop', async () => {
    const { fetchSpy, validateCalls } = createControlledFetch();
    vi.stubGlobal('fetch', fetchSpy);

    act(() => {
      root.render(<BuilderFixture initial={initialSource} />);
    });

    const getValidateButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        (btn) => btn.textContent === 'Validate draft' || btn.textContent === 'Validating…',
      )!;

    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(validateCalls).toHaveLength(1);
    const oldCall = validateCalls[0]!;
    expect(oldCall.signal?.aborted).toBe(false);

    // Drag node index 2 (verify) onto index 1 (review).
    const items = container.querySelectorAll('ol > li');
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: { effectAllowed: '' } });
    act(() => {
      items[2]!.dispatchEvent(dragStart);
      items[1]!.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    });

    expect(oldCall.signal?.aborted).toBe(true);
    expect(container.textContent).toContain('Moved verify to position 2.');

    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(validateCalls).toHaveLength(2);
    const currentCall = validateCalls[1]!;

    await act(async () => {
      currentCall.deferred.resolve(jsonResponse(makeValidation('Current drag diagnostic')));
      await flushMicrotasks();
    });

    await act(async () => {
      oldCall.deferred.resolve(jsonResponse(makeValidation('Old pre-drag diagnostic')));
      await flushMicrotasks();
    });

    const diagnosticsText = container.querySelector('#workflow-diagnostics')?.textContent ?? '';
    expect(diagnosticsText).toContain('Current drag diagnostic');
    expect(diagnosticsText).not.toContain('Old pre-drag diagnostic');
    expect(container.querySelector('pre')?.textContent).toBe(reorderedSource);
    expect(JSON.parse(currentCall.body)).toEqual(reorderedObject);
  });

  it('survives an intervening invalid JSON edit and recovery with all fields intact', async () => {
    const { fetchSpy, validateCalls } = createControlledFetch();
    vi.stubGlobal('fetch', fetchSpy);

    act(() => {
      root.render(<BuilderFixture initial={initialSource} />);
    });

    const getValidateButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        (btn) => btn.textContent === 'Validate draft' || btn.textContent === 'Validating…',
      )!;
    const getTextarea = () => container.querySelector('#workflow-draft') as HTMLTextAreaElement;

    // Validate the initial draft and let the request hang.
    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });
    expect(validateCalls).toHaveLength(1);
    const initialCall = validateCalls[0]!;

    // Make an intervening invalid JSON edit in the real WorkflowEditor textarea.
    act(() => {
      setTextareaValue(getTextarea(), '{"nodes":[{"id":"broken"');
    });

    expect(initialCall.signal?.aborted).toBe(true);
    expect(container.textContent).toContain(
      'Enter a JSON document with uniquely named nodes to use the builder.',
    );
    expect(container.querySelectorAll('ol > li')).toHaveLength(0);
    expect(container.querySelector('pre')).toBeNull();

    // Validating the invalid draft shows an error and does not call fetch.
    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });
    expect(validateCalls).toHaveLength(1);
    expect(container.querySelector('#workflow-diagnostics')?.textContent).toContain(
      'Enter valid JSON within the 256 KiB limit.',
    );

    // Recover by pasting the well-formed JSON back into the editor.
    act(() => {
      setTextareaValue(getTextarea(), initialSource);
    });

    expect(container.querySelectorAll('ol > li')).toHaveLength(4);
    expect(container.querySelector('#workflow-diagnostics')?.textContent).toBe('');

    // Reorder verify above review after recovery.
    act(() => {
      (container.querySelector('[aria-label="Move verify up"]') as HTMLButtonElement).click();
    });

    // Validate the recovered and reordered draft.
    await act(async () => {
      getValidateButton().click();
      await flushMicrotasks();
    });

    expect(validateCalls).toHaveLength(2);
    const recoveredCall = validateCalls[1]!;

    await act(async () => {
      recoveredCall.deferred.resolve(jsonResponse(makeValidation('Recovered draft diagnostic')));
      await flushMicrotasks();
    });

    // Resolve the stale pre-invalid-edit response afterwards.
    await act(async () => {
      initialCall.deferred.resolve(
        jsonResponse(makeValidation('Stale pre-invalid-edit diagnostic')),
      );
      await flushMicrotasks();
    });

    const diagnosticsText = container.querySelector('#workflow-diagnostics')?.textContent ?? '';
    expect(diagnosticsText).toContain('Recovered draft diagnostic');
    expect(diagnosticsText).not.toContain('Stale pre-invalid-edit diagnostic');
    expect(container.querySelector('pre')?.textContent).toBe(reorderedSource);
    expect(JSON.parse(recoveredCall.body)).toEqual(reorderedObject);
  });
});
