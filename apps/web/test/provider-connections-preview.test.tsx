// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import ProviderConnectionsPreview, {
  testMessage,
  type ExampleModelReference,
} from '../app/dashboard-preview/provider-connections';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

async function mount(runTest: (reference: ExampleModelReference) => Promise<unknown>) {
  const node = document.createElement('div');
  const root: Root = createRoot(node);
  await act(async () => root.render(<ProviderConnectionsPreview runTest={runTest} />));
  return {
    node,
    select: async (index: number) => {
      await act(async () => {
        const select = node.querySelector('select')!;
        select.value = select.options[index]!.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    },
    click: async () => act(async () => node.querySelector('button')!.click()),
    unmount: async () => act(async () => root.unmount()),
  };
}

it('maps only the fixed passed response to success', () => {
  expect(testMessage({ status: 'passed', detail: 'synthetic-diagnostic' })).toBe(
    'Connection test passed.',
  );
  for (const result of [
    null,
    { error: 'access_denied', detail: 'synthetic-diagnostic' },
    { error: 'probe_unavailable', detail: 'synthetic-diagnostic' },
    { status: 'failed', detail: 'synthetic-diagnostic' },
    'synthetic-diagnostic',
  ]) {
    expect(testMessage(result)).toBe('Connection test unavailable.');
  }
});

it('keeps the preview simulation happy path', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  await act(async () => root.render(<ProviderConnectionsPreview />));
  await act(async () => node.querySelector('button')!.click());
  expect(node.textContent).toContain('Simulated result: Connection test passed.');
  await act(async () => root.unmount());
});

it('shows fixed pending, passed and unavailable text for each fictional reference', async () => {
  const pending = deferred<unknown>();
  const runner = vi.fn().mockReturnValue(pending.promise);
  const view = await mount(runner);
  expect(view.node.textContent).toContain('Connection test unavailable.');
  expect(view.node.textContent).toContain('Example data only');
  expect(view.node.textContent).toContain('No connection is changed or tested');
  expect(view.node.querySelector('input')).toBeNull();

  await view.click();
  expect(view.node.textContent).toContain('Connection test pending.');
  expect(runner).toHaveBeenCalledWith({
    modelId: '10000000-0000-4000-8000-000000000001',
    modelVersion: 1,
  });
  await act(async () => pending.resolve({ status: 'passed' }));
  expect(view.node.textContent).toContain('Connection test passed.');

  await view.select(2);
  expect(view.node.textContent).toContain('Connection test unavailable.');
  await view.click();
  await act(async () => pending.resolve({ status: 'passed' }));
  expect(runner).toHaveBeenLastCalledWith({
    modelId: '20000000-0000-4000-8000-000000000002',
    modelVersion: 2,
  });
  await view.unmount();
});

it('ignores an older completion after the selected connection or version changes', async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const runner = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const view = await mount(runner);
  await view.click();
  await view.select(2);
  await view.click();
  expect(view.node.textContent).toContain('Connection test pending.');
  await act(async () => first.resolve({ status: 'passed' }));
  expect(view.node.textContent).toContain('Connection test pending.');
  await act(async () => second.resolve({ status: 'passed' }));
  expect(view.node.textContent).toContain('Connection test passed.');
  expect(runner).toHaveBeenCalledTimes(2);
  await view.unmount();
});

it('lets the latest retry win when attempts overlap on the same reference', async () => {
  const first = deferred<unknown>();
  const retry = deferred<unknown>();
  const runner = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const view = await mount(runner);
  await view.click();
  await view.click();
  await act(async () => retry.resolve({ status: 'passed' }));
  expect(view.node.textContent).toContain('Connection test passed.');
  await act(async () => first.resolve({ error: 'access_denied' }));
  expect(view.node.textContent).toContain('Connection test passed.');
  await view.unmount();
});

it('renders denied, unavailable and thrown responses as fixed text without diagnostics', async () => {
  const failure = deferred<unknown>();
  const cases: Array<Promise<unknown>> = [
    Promise.resolve({ error: 'access_denied', detail: 'synthetic-secret' }),
    Promise.resolve({ error: 'probe_unavailable', detail: 'synthetic-secret' }),
    failure.promise,
  ];
  for (const [index, response] of cases.entries()) {
    const view = await mount(() => response);
    await view.click();
    if (index === 2) {
      await act(async () => failure.reject(new Error('synthetic-secret')));
    }
    expect(view.node.textContent).toContain('Connection test unavailable.');
    expect(view.node.innerHTML).not.toContain('synthetic-secret');
    expect(view.node.innerHTML).not.toContain('access_denied');
    expect(view.node.innerHTML).not.toContain('probe_unavailable');
    await view.unmount();
  }
});
