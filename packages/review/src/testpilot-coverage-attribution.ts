import { z } from 'zod';
import { evaluateTestPilotCi } from './test-pilot-ci.js';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Id = z.string().min(1).max(200).regex(/\S/u);
const Path = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !/[\\:]/u.test(value) &&
      ![...value].some((character) => {
        const code = character.codePointAt(0)!;
        return code < 32 || code === 127;
      }) &&
      !value.split('/').some((part) => part === '' || part === '.' || part === '..'),
  );
const Range = z
  .strictObject({
    start: z.number().int().positive().safe(),
    end: z.number().int().positive().safe(),
  })
  .refine((range) => range.end >= range.start);
const Input = z.strictObject({
  scope: Scope,
  findings: z
    .array(
      z.strictObject({
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  locations: z.array(Scope.extend({ findingId: Id, path: Path, range: Range })).max(5000),
  reports: z
    .array(
      z.strictObject({
        ...Scope.shape,
        reportId: Id,
        tier: z.union([z.literal(1), z.literal(2)]),
        files: z
          .array(
            z.strictObject({
              ...Scope.shape,
              path: Path,
              covered: z.array(Range).max(20000),
              uncovered: z.array(Range).max(20000),
            }),
          )
          .max(5000),
      }),
    )
    .max(64),
  testEvidence: z
    .array(
      Scope.extend({
        id: Id,
        kind: z.enum(['test-runs', 'hypothesis', 'fast-check', 'stryker']),
        tier: z.union([z.literal(1), z.literal(2)]),
        source: z.enum(['test', 'runtime']),
        outcome: z.enum(['failed', 'passed', 'skipped']),
        matchedFindingId: Id.nullable(),
      }),
    )
    .max(1936)
    .default([]),
});

type Range = z.infer<typeof Range>;
type Scope = z.infer<typeof Scope>;
type Input = z.input<typeof Input>;
const sameScope = (a: Scope, b: Scope) =>
  a.installationId === b.installationId &&
  a.repositoryId === b.repositoryId &&
  a.headSha === b.headSha;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function overlaps(a: Range, b: Range): Range | undefined {
  const start = Math.max(a.start, b.start),
    end = Math.min(a.end, b.end);
  return start <= end ? { start, end } : undefined;
}
function assertDisjoint(ranges: readonly Range[]): void {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i]!.start <= sorted[i - 1]!.end)
      throw new TypeError('Ambiguous overlapping coverage ranges');
}

/** Projects caller-verified normalized coverage into contextual TestPilot CI evidence. */
export function attributeTestPilotCoverage(input: Input) {
  const snapshot = Input.parse(input);
  if (snapshot.reports.length + snapshot.testEvidence.length > 2000)
    throw new TypeError('Evidence limit exceeded');
  const findingIds = new Set(snapshot.findings.map((finding) => finding.id));
  if (findingIds.size !== snapshot.findings.length) throw new TypeError('Duplicate finding ID');
  const locationKeys = new Set<string>();
  for (const location of snapshot.locations) {
    if (!sameScope(location, snapshot.scope))
      throw new TypeError('Finding location scope mismatch');
    if (!findingIds.has(location.findingId)) throw new TypeError('Unknown finding location ID');
    const key = JSON.stringify([location.findingId, location.path]);
    if (locationKeys.has(key)) throw new TypeError('Ambiguous duplicate finding location');
    locationKeys.add(key);
  }
  const reportIds = new Set<string>();
  const fileCount = snapshot.reports.reduce((sum, report) => sum + report.files.length, 0);
  const rangeCount = snapshot.reports.reduce(
    (sum, report) =>
      sum + report.files.reduce((n, file) => n + file.covered.length + file.uncovered.length, 0),
    0,
  );
  if (
    fileCount > 100000 ||
    rangeCount > 100000 ||
    snapshot.locations.length * Math.max(1, rangeCount) > 1_000_000
  )
    throw new TypeError('Coverage input limit exceeded');
  const reportEvidence: Array<{
    reportId: string;
    findingId: string;
    path: string;
    status: 'covered' | 'uncovered' | 'unmeasured';
    range: Range;
  }> = [];
  for (const report of snapshot.reports) {
    if (!sameScope(report, snapshot.scope)) throw new TypeError('Coverage report scope mismatch');
    if (reportIds.has(report.reportId)) throw new TypeError('Duplicate coverage report ID');
    reportIds.add(report.reportId);
    const paths = new Set<string>();
    for (const file of report.files) {
      if (!sameScope(file, snapshot.scope)) throw new TypeError('Coverage file scope mismatch');
      if (paths.has(file.path)) throw new TypeError('Duplicate coverage file path');
      paths.add(file.path);
      assertDisjoint(file.covered);
      assertDisjoint(file.uncovered);
      for (const a of file.covered)
        for (const b of file.uncovered)
          if (overlaps(a, b)) throw new TypeError('Conflicting coverage observations');
      const locations = snapshot.locations.filter((location) => location.path === file.path);
      for (const location of locations) {
        const observed = [
          ...file.covered.map((range) => ({ range, status: 'covered' as const })),
          ...file.uncovered.map((range) => ({ range, status: 'uncovered' as const })),
        ];
        const intersections = observed
          .flatMap(({ range, status }) => {
            const intersection = overlaps(location.range, range);
            return intersection ? [{ range: intersection, status }] : [];
          })
          .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
        let cursor = location.range.start;
        for (const item of intersections) {
          if (cursor < item.range.start)
            reportEvidence.push({
              reportId: report.reportId,
              findingId: location.findingId,
              path: file.path,
              status: 'unmeasured',
              range: { start: cursor, end: item.range.start - 1 },
            });
          reportEvidence.push({
            reportId: report.reportId,
            findingId: location.findingId,
            path: file.path,
            status: item.status,
            range: item.range,
          });
          cursor = item.range.end + 1;
        }
        if (cursor <= location.range.end)
          reportEvidence.push({
            reportId: report.reportId,
            findingId: location.findingId,
            path: file.path,
            status: 'unmeasured',
            range: { start: cursor, end: location.range.end },
          });
      }
    }
  }
  reportEvidence.sort(
    (a, b) =>
      cmp(a.reportId, b.reportId) ||
      cmp(a.path, b.path) ||
      cmp(a.findingId, b.findingId) ||
      a.range.start - b.range.start ||
      cmp(a.status, b.status),
  );
  const evidence = [
    ...reportEvidence.map((item, index) => ({
      ...snapshot.scope,
      id: `coverage-${index + 1}`,
      kind: 'coverage' as const,
      tier: snapshot.reports.find((r) => r.reportId === item.reportId)!.tier,
      source: 'context' as const,
      outcome: 'passed' as const,
      matchedFindingId: item.findingId,
    })),
    ...snapshot.testEvidence,
  ];
  if (evidence.length > 2000) throw new TypeError('Evidence limit exceeded');
  const evidenceIds = new Set(evidence.map((record) => record.id));
  if (evidenceIds.size !== evidence.length) throw new TypeError('Duplicate evidence ID');
  const projected = evaluateTestPilotCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings,
    evidence,
  });
  return { ...projected, coverage: reportEvidence };
}
