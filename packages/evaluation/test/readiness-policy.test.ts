import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  loadReadinessCorpus,
  parseReadinessCorpus,
  ReadinessCorpusError,
} from '../src/readiness-corpus.js';
import { runReadinessEvaluation, evaluateReadinessCorpus } from '../src/readiness-runtime.js';
import { readinessMain } from '../src/readiness-cli.js';

const path = fileURLToPath(
  new URL('../../../fixtures/evaluation/readiness-policy-v1.json', import.meta.url),
);
async function fixture() {
  return JSON.parse(await readFile(path, 'utf8'));
}

describe('versioned readiness policy replay (offline synthetic provider)', () => {
  it('executes all five classes and preserves nonapproval separately from testcase matches', async () => {
    const report = await evaluateReadinessCorpus(path);
    expect(report.policyFloor).toEqual({
      requiredMatchRate: 1,
      status: 'passed',
      matchedCases: 10,
      totalCases: 10,
    });
    expect(new Set(report.cases.map((c) => c.class))).toEqual(
      new Set(['pass', 'advisory', 'block', 'inconclusive', 'fail_closed']),
    );
    expect(report.reviewedWorkflows).toEqual({ approved: 3, nonapproved: 7 });
    expect(report.publication).toEqual({ dryRun: true, actualWrites: 0, approvePlans: 1 });
    expect(report.modelQuality).toEqual({ status: 'not_measured', precision: null, recall: null });
    expect(report.corpusSha256).toMatch(/^[a-f0-9]{64}$/);
    const sticky = report.cases.find((c) => c.caseId === 'sticky-inconclusive-accepted')!;
    expect(sticky.lifecycleStates).toEqual(['confirmed']);
    expect(sticky.actual.workflowState).toBe('disputed');
    expect(sticky.reasons).toContain('explicit consensus was inconclusive');
    for (const c of report.cases.filter((c) => c.class === 'fail_closed')) {
      expect(c.policyTestcaseStatus).toBe('matched');
      expect(c.workflowApproved).toBe(false);
      expect(c.actual.checkConclusion).not.toBe('success');
      expect(c.engineExecutionStatus).toBe('completed');
    }
    expect(await evaluateReadinessCorpus(path)).toEqual(report);
  });

  it('fails the strict floor for each deliberately wrong expected field without skipping the case', async () => {
    for (const [key, wrong] of Object.entries({
      workflowState: 'failed',
      checkConclusion: 'failure',
      reviewEvent: 'APPROVE',
      completion: 'failed',
      blocking: true,
      requiresHuman: true,
    })) {
      const corpus = await fixture();
      corpus.cases[0].expected[key] = wrong;
      const report = await runReadinessEvaluation(corpus);
      expect(report.policyFloor).toEqual({
        requiredMatchRate: 1,
        status: 'failed',
        matchedCases: 9,
        totalCases: 10,
      });
      expect(report.cases[0]?.mismatches).toEqual([key]);
      expect(report.cases[0]?.policyTestcaseStatus).toBe('mismatched');
    }
  });

  it('rejects missing, malformed, duplicate and unsupported cases before replay', async () => {
    const mutations = [
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases = [];
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases.pop();
        c.cases = c.cases.filter((x: { class: string }) => x.class !== 'block');
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases.push(c.cases[0]);
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        delete c.cases[0].expected.checkConclusion;
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases[0].input.requiredWork = 'cancelled';
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases[0].expected.workflowState = 'passed';
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases[0].input.provider = 'live';
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.version = 2;
      },
      (c: Awaited<ReturnType<typeof fixture>>) => {
        c.cases = Array(33).fill(c.cases[0]);
      },
    ];
    for (const mutate of mutations) {
      const corpus = await fixture();
      mutate(corpus);
      expect(() => parseReadinessCorpus(corpus)).toThrow(ReadinessCorpusError);
      await expect(runReadinessEvaluation(corpus)).rejects.toThrow(ReadinessCorpusError);
    }
  });

  it('CLI exits nonzero for wrong expectations, missing files, bad JSON and unsafe file inputs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ctr-readiness-'));
    const output: string[] = [];
    try {
      expect(await readinessMain([path], (text) => output.push(text))).toBe(0);
      expect(JSON.parse(output.pop()!).policyFloor.status).toBe('passed');
      const wrong = await fixture();
      wrong.cases[0].expected.workflowState = 'failed';
      const altered = join(directory, 'wrong.json');
      await writeFile(altered, JSON.stringify(wrong));
      expect(await readinessMain([altered], (text) => output.push(text))).toBe(1);
      expect(JSON.parse(output.pop()!).cases[0].mismatches).toEqual(['workflowState']);
      for (const bytes of ['{', ' '.repeat(65537), Buffer.from([0xff])]) {
        await writeFile(altered, bytes);
        await expect(loadReadinessCorpus(altered)).rejects.toThrow(ReadinessCorpusError);
      }
      const link = join(directory, 'link.json');
      await symlink(path, link);
      for (const args of [[], [directory], [link], [join(directory, 'missing')], [path, path]]) {
        expect(await readinessMain(args, (text) => output.push(text))).toBe(1);
        expect(JSON.parse(output.pop()!).status).toBe('failed');
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
