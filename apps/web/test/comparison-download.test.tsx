// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ComparisonPage, { assessments } from '../app/dashboard-preview/comparison/page';
import { Comparison } from '../app/dashboard-preview/comparison/comparison';
import { ComparisonExport } from '../app/dashboard-preview/comparison/export';
import { renderComparisonMarkdown } from '../app/dashboard-preview/comparison/markdown';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let blobs: Map<string, NodeBlob>;
let createUrl: ReturnType<typeof vi.fn>;
let revokeUrl: ReturnType<typeof vi.fn>;

function mount(element: ReactNode) {
  if (root) {
    const previousRoot = root;
    act(() => previousRoot.unmount());
  }
  host?.remove();
  host = document.createElement('div');
  document.body.append(host);
  const nextRoot = createRoot(host);
  root = nextRoot;
  act(() => nextRoot.render(element));
}

function clickExport() {
  const button = host?.querySelector('button');
  if (!button) throw new Error('Missing export button');
  act(() => button.click());
  return button;
}

beforeEach(() => {
  blobs = new Map();
  createUrl = vi.fn((blob: Blob) => {
    const url = `blob:download-${blobs.size}`;
    blobs.set(url, blob as NodeBlob);
    return url;
  });
  revokeUrl = vi.fn();
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('URL', { ...URL, createObjectURL: createUrl, revokeObjectURL: revokeUrl });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  if (root) {
    const currentRoot = root;
    act(() => currentRoot.unmount());
    root = undefined;
  }
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('comparison Markdown download', () => {
  it('renders the route with an accessible control and downloads renderer UTF-8 bytes', async () => {
    mount(createElement(ComparisonPage));
    expect(host?.textContent).toContain('Example data only');
    const button = host!.querySelector('button');
    expect(button?.textContent).toBe('Download comparison as Markdown');
    expect(button?.getAttribute('type')).toBe('button');

    const anchors: HTMLAnchorElement[] = [];
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((
      tag: string,
      options?: ElementCreationOptions,
    ) => {
      const element = originalCreate(tag, options);
      if (tag === 'a') anchors.push(element as HTMLAnchorElement);
      return element;
    }) as typeof document.createElement);
    clickExport();

    expect(anchors[0]?.download).toBe('assessment-comparison.md');
    const blob = blobs.get(anchors[0]!.href);
    expect(blob).toBeDefined();
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect(new TextDecoder().decode(bytes)).toBe(renderComparisonMarkdown(assessments));
    expect(revokeUrl).toHaveBeenCalledWith(anchors[0]!.href);
    expect(anchors[0]?.isConnected).toBe(false);
  });

  it('uses the same deterministic bytes for reordered findings and preserves partial and sanitized output', async () => {
    const reordered = structuredClone(assessments) as typeof assessments;
    reordered.forEach((assessment) => assessment.findings.reverse());
    mount(createElement(Comparison, { assessments: reordered }));
    act(() => root!.render(createElement(ComparisonExport, { assessments: reordered })));
    clickExport();
    const [blob] = blobs.values();
    expect(new TextDecoder().decode(new Uint8Array(await blob!.arrayBuffer()))).toBe(
      renderComparisonMarkdown(reordered),
    );

    const incomplete = structuredClone(assessments) as typeof assessments;
    incomplete[0].findings[0]!.title = '<script>markup</script> & | injected';
    mount(createElement(ComparisonExport, { assessments: incomplete }));
    clickExport();
    const last = [...blobs.values()].at(-1)!;
    const output = new TextDecoder().decode(new Uint8Array(await last.arrayBuffer()));
    expect(output).toContain('Not yet reported; assessment is incomplete');
    expect(output).not.toContain('<script>');
    expect(output).toContain('\\| injected');
  });

  it('rejects duplicate identities and supports keyboard activation on the native button', () => {
    const duplicate = structuredClone(assessments) as typeof assessments;
    duplicate[0].findings.push({ ...duplicate[0].findings[0]! });
    mount(createElement(ComparisonExport, { assessments: duplicate }));
    expect(host!.querySelector('button')?.disabled).toBe(true);
    expect(host!.querySelector('[role="status"]')?.textContent).toContain(
      'duplicate finding identities',
    );

    mount(createElement(ComparisonExport, { assessments }));
    const button = host!.querySelector('button')!;
    const keydown = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    button.dispatchEvent(keydown);
    button.click(); // Native button keyboard activation dispatches click.
    expect(createUrl).toHaveBeenCalledTimes(1);
  });

  it('releases every temporary browser resource across repeated exports', () => {
    mount(createElement(ComparisonExport, { assessments }));
    clickExport();
    clickExport();
    expect(createUrl).toHaveBeenCalledTimes(2);
    expect(revokeUrl).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('a[download="assessment-comparison.md"]')).toHaveLength(0);
  });

  it('cleans up the anchor and object URL when the browser click fails', () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('blocked');
    });
    mount(createElement(ComparisonExport, { assessments }));
    clickExport();
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain('could not be prepared');
    expect(document.querySelector('a[download="assessment-comparison.md"]')).toBeNull();
    expect(revokeUrl).toHaveBeenCalledTimes(1);
  });
});
