import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadScopingCorpus, loadScopingCase, type ScopingCorpus } from '../src/scoping-corpus.js';

const corpusPath = resolve('../../fixtures/evaluation/scoping-v1/corpus.json');
const temporary: string[] = [];
async function modified(change: (data: ScopingCorpus) => void): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'scoping-'));
  temporary.push(directory);
  const data = JSON.parse(await readFile(corpusPath, 'utf8')) as ScopingCorpus;
  change(data);
  const path = join(directory, 'corpus.json');
  await writeFile(path, JSON.stringify(data));
  return path;
}
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('scoping corpus', () => {
  it('loads three distinct project shapes in stable order with grounded expectations', async () => {
    const first = await loadScopingCorpus(corpusPath);
    expect(first.cases).toHaveLength(3);
    expect(first).toEqual(await loadScopingCorpus(corpusPath));
    expect(first.cases.map((item) => item.id)).toEqual(
      [...first.cases.map((item) => item.id)].sort(),
    );
    for (const item of first.cases) {
      expect(item.answers.length).toBeGreaterThan(1);
      expect(item.requirements.length).toBeGreaterThan(0);
      expect(item.contradictions.length).toBeGreaterThan(0);
    }
  });
  it('extracts a single case and rejects unknown identifiers', async () => {
    const corpus = await loadScopingCorpus(corpusPath);
    expect(await loadScopingCase(corpusPath, corpus.cases[1]!.id)).toEqual(corpus.cases[1]);
    await expect(loadScopingCase(corpusPath, 'missing')).rejects.toThrow();
  });
  it('rejects unresolved references even when extracting a different case', async () => {
    const path = await modified((data) => {
      data.cases[1]!.requirements[0]!.answerIds = ['unknown'];
    });
    await expect(loadScopingCorpus(path)).rejects.toThrow();
    await expect(loadScopingCase(path, 'browser-portal')).rejects.toThrow();
    const contradiction = await modified((data) => {
      data.cases[0]!.contradictions[0]!.answerIds[0] = 'unknown';
    });
    await expect(loadScopingCorpus(contradiction)).rejects.toThrow();
  });
  it('rejects a conflicting answer as its own resolution', async () => {
    const path = await modified((data) => {
      const portal = data.cases.find((item) => item.id === 'browser-portal')!;
      portal.contradictions.find((item) => item.id === 'c1')!.resolutionAnswerId = 'a2';
    });
    await expect(loadScopingCorpus(path)).rejects.toThrow('Invalid scoping corpus');
    await expect(loadScopingCase(path, 'partner-api')).rejects.toThrow('Invalid scoping corpus');
  });
  it('rejects duplicate case, answer, requirement and contradiction identifiers', async () => {
    for (const change of [
      (data: ScopingCorpus) => {
        data.cases[1]!.id = data.cases[0]!.id;
      },
      (data: ScopingCorpus) => {
        data.cases[0]!.answers[1]!.id = data.cases[0]!.answers[0]!.id;
      },
      (data: ScopingCorpus) => {
        data.cases[0]!.requirements.push(data.cases[0]!.requirements[0]!);
      },
      (data: ScopingCorpus) => {
        data.cases[0]!.contradictions.push(data.cases[0]!.contradictions[0]!);
      },
    ])
      await expect(loadScopingCorpus(await modified(change))).rejects.toThrow();
  });
  it('rejects oversized and malformed files', async () => {
    const path = await modified(() => {});
    await writeFile(path, 'x'.repeat(1024 * 1024 + 1));
    await expect(loadScopingCorpus(path)).rejects.toThrow();
    await writeFile(path, '{');
    await expect(loadScopingCorpus(path)).rejects.toThrow();
  });
});
