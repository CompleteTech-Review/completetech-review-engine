import { Buffer } from 'node:buffer';
import {
  chmodSync,
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkpointQuery,
  classifyReceipts,
  writeReferenceCheckpoint,
} from './support/reference-checkpoint.js';

describe('reference checkpoint', () => {
  it('retains a private valid checkpoint and preserves it when the next value is too large', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-reference-checkpoint-'));
    const path = join(dir, 'checkpoint.json');
    try {
      writeReferenceCheckpoint(path, { phase: 'initial', incomplete: true });
      expect(() => writeReferenceCheckpoint(path, { data: 'x'.repeat(1_000_000) })).toThrow();
      expect(() =>
        writeReferenceCheckpoint(path, { phase: 'workload' }, (() => 0) as typeof writeSync),
      ).toThrow();
      const fd = openSync(path, 'r');
      try {
        expect(fstatSync(fd).mode & 0o7777).toBe(0o600);
        expect(JSON.parse(readFileSync(fd, 'utf8'))).toEqual({
          phase: 'initial',
          incomplete: true,
        });
      } finally {
        closeSync(fd);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reference receipt classification', () => {
  it('counts invalid, unexpected and duplicate receipts without returning IDs', () => {
    const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const unexpected = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const body = (value: string) => JSON.stringify({ version: 1, id: value });
    expect(
      classifyReceipts([body(id), body(id), body(unexpected), 'bad', '{}'], new Map([[id, 7]])),
    ).toEqual({ matched: [7], invalid: 2, duplicate: 1, unexpected: 1 });
  });
});

describe('sanitized checkpoint schema', () => {
  it('accepts writer phase values and rejects impossible combinations', async () => {
    const url = new URL('./support/validate-reference-checkpoint.mjs', import.meta.url);
    const { validCheckpoint } = (await import(url.href)) as {
      validCheckpoint(value: unknown): boolean;
    };
    const initial = {
      version: 2,
      variant: 'direct',
      phase: 'initial',
      incomplete: true,
      truncated: false,
      probeTermination: null,
      completedCount: 0,
      unknownOfferCount: 1000,
      rowSnapshot: 'unknown',
      receiptProbe: 'unknown',
      offers: [],
      intersections: {
        missingRow: null,
        pendingMissing: null,
        acceptedMissing: null,
        unavailableMissing: null,
      },
      invalidReferences: null,
      duplicateReferences: null,
      unexpectedReferences: null,
      databaseStages: {},
    };
    const unknownOffers = Array.from({ length: 1000 }, (_, index) => ({
      index,
      status: 202,
      row: 'unknown',
      state: null,
      receiptObserved: null,
    }));
    const workload = {
      ...initial,
      phase: 'workload',
      completedCount: 25,
      unknownOfferCount: 975,
      offers: unknownOffers.slice(0, 25),
    };
    const finished = {
      ...initial,
      completedCount: 1000,
      unknownOfferCount: 0,
      offers: unknownOffers,
    };
    const rows = unknownOffers.map((o) => ({ ...o, row: 'present', state: 'queued' }));
    const before = {
      ...finished,
      phase: 'before-drain',
      rowSnapshot: 'available',
      offers: rows,
      intersections: { ...initial.intersections, missingRow: [] },
    };
    const observedRows = rows.map((o) => ({ ...o, receiptObserved: true }));
    const after = {
      ...before,
      phase: 'after-drain',
      receiptProbe: 'partial',
      probeTermination: 'three_empty',
      offers: observedRows,
      intersections: {
        missingRow: [],
        pendingMissing: [],
        acceptedMissing: [],
        unavailableMissing: [],
      },
      invalidReferences: 0,
      duplicateReferences: 0,
      unexpectedReferences: 0,
    };
    const unavailable = {
      ...before,
      phase: 'drain-unavailable',
      receiptProbe: 'unavailable',
      probeTermination: 'unavailable',
    };
    const { readValidatedCheckpoint, stageValidatedCheckpoint } = (await import(url.href)) as {
      readValidatedCheckpoint(path: string): unknown;
      stageValidatedCheckpoint(source: string, destination: string): void;
    };
    const dir = mkdtempSync(join(tmpdir(), 'ctr-validator-'));
    const path = join(dir, 'checkpoint.json');
    const link = join(dir, 'link.json');
    const oversize = join(dir, 'oversize.json');
    const invalid = join(dir, 'invalid.json');
    try {
      writeFileSync(path, JSON.stringify(initial), { mode: 0o600 });
      expect(readValidatedCheckpoint(path)).toEqual(initial);
      const staged = join(dir, 'staged.json');
      stageValidatedCheckpoint(path, staged);
      expect(readFileSync(staged, 'utf8')).toBe(JSON.stringify(initial) + '\n');
      expect(readValidatedCheckpoint(staged)).toEqual(initial);
      expect(() => stageValidatedCheckpoint(path, staged)).toThrow();
      symlinkSync(path, link);
      expect(() => readValidatedCheckpoint(link)).toThrow();
      expect(() => readValidatedCheckpoint(dir)).toThrow();
      chmodSync(path, 0o644);
      expect(() => readValidatedCheckpoint(path)).toThrow();
      chmodSync(path, 0o1600);
      const specialFd = openSync(path, 'r');
      try {
        expect(fstatSync(specialFd).mode & 0o7777).toBe(0o1600);
      } finally {
        closeSync(specialFd);
      }
      expect(() => readValidatedCheckpoint(path)).toThrow();
      const oversizedContent = JSON.stringify(initial).padEnd(1_000_001, ' ');
      expect(JSON.parse(oversizedContent)).toEqual(initial);
      expect(Buffer.byteLength(oversizedContent)).toBeGreaterThan(1_000_000);
      writeFileSync(oversize, oversizedContent, { flag: 'wx', mode: 0o600 });
      expect(() => readValidatedCheckpoint(oversize)).toThrow();
      writeFileSync(invalid, JSON.stringify({ ...initial, rawId: 'secret' }), {
        flag: 'wx',
        mode: 0o600,
      });
      expect(() => readValidatedCheckpoint(invalid)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const value of [
      initial,
      workload,
      { ...finished, phase: 'workload' },
      { ...workload, phase: 'workload-failed' },
      { ...finished, phase: 'query-failure' },
      before,
      unavailable,
      after,
      { ...after, probeTermination: 'batch_bound', truncated: true },
      {
        ...after,
        probeTermination: 'unreported',
        truncated: null,
        offers: [
          { ...observedRows[0], receiptObserved: false },
          { ...observedRows[1], status: 503, state: 'pending', receiptObserved: false },
          { ...unknownOffers[2], status: 503, row: 'missing' },
          ...observedRows.slice(3),
        ],
        intersections: {
          missingRow: [2],
          pendingMissing: [1],
          acceptedMissing: [0],
          unavailableMissing: [1],
        },
      },
    ])
      expect(validCheckpoint(value)).toBe(true);
    for (const value of [
      { ...initial, rawId: 'secret' },
      { ...initial, incomplete: false },
      { ...workload, rowSnapshot: 'available', receiptProbe: 'partial' },
      { ...initial, phase: 'query-failure' },
      { ...initial, phase: 'after-drain', receiptProbe: 'partial' },
      { ...before, completedCount: 999, unknownOfferCount: 1, offers: rows.slice(0, 999) },
      { ...after, probeTermination: 'batch_bound', truncated: false },
      { ...after, probeTermination: 'three_empty', truncated: true },
      { ...after, probeTermination: 'unreported', truncated: true },
      { ...after, probeTermination: 'unreported', truncated: false },
      { ...unavailable, probeTermination: null },
      {
        ...after,
        offers: [{ ...observedRows[0], receiptObserved: null }, ...observedRows.slice(1)],
      },
      { ...after, intersections: { ...after.intersections, acceptedMissing: null } },
      { ...before, intersections: { ...before.intersections, acceptedMissing: [] } },
    ])
      expect(validCheckpoint(value)).toBe(false);
  });
});

describe('diagnostic failures', () => {
  it('keeps the initial checkpoint if setup fails early', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctr-early-'));
    const path = join(dir, 'checkpoint.json');
    try {
      expect(() => {
        writeReferenceCheckpoint(path, { phase: 'initial', incomplete: true });
        throw new Error('synthetic setup failure');
      }).toThrow();
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
        phase: 'initial',
        incomplete: true,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('records query failure and propagates the original failure', async () => {
    const phases: string[] = [];
    const failure = new Error('synthetic');
    await expect(
      checkpointQuery(
        () => Promise.reject(failure),
        () => phases.push('query-failure'),
      ),
    ).rejects.toBe(failure);
    expect(phases).toEqual(['query-failure']);
  });
});
