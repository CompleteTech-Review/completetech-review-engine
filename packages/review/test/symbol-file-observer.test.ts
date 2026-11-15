import { describe, expect, it } from 'vitest';
import { observeSymbolFile } from '../src/index.js';

const base = { tenantId:'11111111-1111-4111-8111-111111111111', runId:'22222222-2222-4222-8222-222222222222', snapshotId:'33333333-3333-4333-8333-333333333333', headSha:'a'.repeat(40), captureContentHash:'b'.repeat(64), path:'a.ts', content:'function f() {}' };
describe('one-file syntax observation', () => {
  it('uses the literal LF-domain ID oracle and freezes detached output', async () => {
    const data={...base}; const pending=observeSymbolFile(data); data.content='changed';
    const result=await pending;
    expect(result.symbols).toEqual([{id:'12eb1bbb656c924b95652982b1cd2fbc1c17d1bb83b6a98a4030f4ce06a8e261',file:'a.ts',kind:'function',label:'f',startLine:1,endLine:1}]);
    expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.binding)).toBe(true); expect(Object.isFrozen(result.symbols)).toBe(true); expect(Object.isFrozen(result.symbols[0])).toBe(true);
  });
  it('accepts empty supported text and rejects unsupported extensions', async () => {
    const result=await observeSymbolFile({...base,content:''}); expect(result.symbols).toEqual([]);
    expect(result.sourceDigest).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    await expect(observeSymbolFile({...base,path:'a.json'})).rejects.toMatchObject({reason:'unsupported'});
  });
  it('pins multibyte bytes, CRLF and lone CR positions independently', async () => {
    const result=await observeSymbolFile({...base,content:'// é\r\nconst x=1;\rfunction y() {}'});
    expect(result.sourceDigest).toBe('8c153361f750e6f9a6894049cd490c48d29ea15a560e270c7c3f1ec02cab4602');
    expect(result.symbols).toEqual([
      {id:'3975a548c5c554d2be1bd4e052e58a137375ca7fd36251fcbd5cc3e7bd72064e',file:'a.ts',kind:'variable',label:'x',startLine:2,endLine:2},
      {id:'d8d0e015221105d03d41b71ed21c7fd098a84212f60a92bf12660e4cfcd1bbca',file:'a.ts',kind:'function',label:'y',startLine:3,endLine:3},
    ]);
  });
  it('observes declarations only and returns deterministic sorted IDs', async () => {
    const content='import {x} from "x";\nfunction f() {}\nclass C {}\ninterface I {}\ntype T = string;\nenum E { A }\nconst x=1, y=2;\nnamespace N { export class Hidden {} }';
    const a=await observeSymbolFile({...base,content}); const b=await observeSymbolFile({...base,content});
    expect(a).toEqual(b); expect(a.symbols.map((x) => x.label).sort()).toEqual(['C','E','I','T','f','x','y']);
    expect(a.symbols.map((x) => x.id)).toEqual(a.symbols.map((x) => x.id).sort());
  });
  it.each(['const {x} = y;', 'export default function() {}', 'function f() {}\nfunction f() {}'])('rejects unsupported declarations: %s', async (content) => {
    await expect(observeSymbolFile({...base,content})).rejects.toMatchObject({reason:'unsupported'});
  });
  it('rejects malformed shapes without invoking accessors and normalizes proxy traps', async () => {
    let called=false; const withGetter={...base}; Object.defineProperty(withGetter,'content',{enumerable:true,get(){called=true;return 'x';}});
    await expect(observeSymbolFile(withGetter)).rejects.toMatchObject({reason:'invalid_input'}); expect(called).toBe(false);
    await expect(observeSymbolFile(new Proxy(base,{ownKeys(){throw Error('private');}}))).rejects.toMatchObject({reason:'invalid_input'});
    await expect(observeSymbolFile({...base,path:'../secret.ts'})).rejects.toMatchObject({reason:'invalid_input'});
    await expect(observeSymbolFile({...base,content:'\ud800'})).rejects.toMatchObject({reason:'invalid_input'});
  });
  it('rejects over-limit input before worker admission', async () => {
    await expect(observeSymbolFile({...base,content:'x'.repeat(524289)})).rejects.toMatchObject({reason:'resource_limit'});
    await expect(observeSymbolFile({...base,path:'x'.repeat(4097)})).rejects.toMatchObject({reason:'resource_limit'});
  });
  it('maps parser diagnostics to unavailable', async () => {
    await expect(observeSymbolFile({...base,content:'function f( {'})).rejects.toMatchObject({reason:'unavailable'});
  });
});

describe('observer worker ownership', () => {
  it('does not release admission while termination is pending', async () => {
    const { vi } = await import('vitest'); vi.resetModules();
    let finishTermination!: (value: number) => void;
    const termination = new Promise<number>((resolve) => { finishTermination=resolve; });
    const workers: Array<{ listeners: Record<string,(value?: unknown) => void> }> = [];
    vi.doMock('node:worker_threads', () => ({ Worker: class {
      listeners: Record<string,(value?: unknown) => void> = {};
      constructor() { workers.push(this); }
      on(name: string, fn: (value?: unknown) => void) { this.listeners[name]=fn; return this; }
      terminate() { return termination; }
    } }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const promises=Array.from({length:4},() => observe({...base,content:''}));
      for (const worker of workers) worker.listeners.message?.({items:[]});
      await expect(observe({...base,content:''})).rejects.toMatchObject({reason:'resource_limit'});
      let done=false; void promises[0]!.then(() => {done=true;}); await Promise.resolve(); expect(done).toBe(false);
      finishTermination(0); await Promise.all(promises);
    } finally { vi.doUnmock('node:worker_threads'); vi.resetModules(); }
  });
  it('quarantines a slot after rejected termination', async () => {
    const { vi } = await import('vitest'); vi.resetModules();
    const workers: Array<{ listeners: Record<string,(value?: unknown) => void> }> = [];
    vi.doMock('node:worker_threads', () => ({ Worker: class {
      listeners: Record<string,(value?: unknown) => void> = {};
      constructor() { workers.push(this); }
      on(name: string, fn: (value?: unknown) => void) { this.listeners[name]=fn; return this; }
      terminate() { return Promise.reject(Error('private')); }
    } }));
    try {
      const { observeSymbolFile: observe } = await import('../src/symbol-file-observer.js');
      const promises=Array.from({length:4},() => observe({...base,content:''}));
      for (const worker of workers) worker.listeners.message?.({items:[]});
      for (const promise of promises) await expect(promise).rejects.toMatchObject({reason:'unavailable'});
      await expect(observe({...base,content:''})).rejects.toMatchObject({reason:'resource_limit'});
    } finally { vi.doUnmock('node:worker_threads'); vi.resetModules(); }
  });
});
