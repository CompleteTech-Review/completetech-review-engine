import { evaluateFrontendCi } from './frontend-forge-ci.js';
import type { NormalizedJunit } from './junit.js';
import { evaluateFrontendTscDiagnostics } from './frontend-tsc-diagnostics.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
interface Finding {
  readonly id: string;
  readonly evidenceLevel: Level;
}
interface Project extends AnnotationScope {
  readonly id: string;
  readonly status: 'succeeded' | 'partial' | 'missing' | 'failed';
  readonly pinnedVersion: string;
  readonly executedVersion: string;
  readonly configPath: string;
  readonly diagnostics: readonly {
    readonly code: number;
    readonly category: 'error' | 'warning' | 'suggestion' | 'message';
    readonly path?: string;
    readonly span?: {
      readonly startLine: number;
      readonly startColumn: number;
      readonly endLine: number;
      readonly endColumn: number;
    };
  }[];
}
interface Report extends AnnotationScope {
  readonly id: string;
  readonly evidence: NormalizedJunit;
}

/** Compose normalized sources from one complete, caller-authorized head snapshot. */
export function evaluateFrontendCompilerTestComposition(input: {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly otherCiEvidencePresent: boolean;
  readonly projects: readonly Project[];
  readonly findings: readonly Finding[];
  readonly diagnosticLinks: readonly {
    readonly findingId: string;
    readonly projectId: string;
    readonly diagnosticIndex: number;
    readonly verified: true;
  }[];
  readonly reports: readonly Report[];
  readonly testMatches: readonly {
    readonly findingId: string;
    readonly reportId: string;
    readonly testCaseIndex: number;
  }[];
}): {
  readonly findings: readonly Finding[];
  readonly card: string;
  readonly summary: string;
  readonly availability: { readonly typescript: string; readonly tests: string };
} {
  const compiler = evaluateFrontendTscDiagnostics({
    scope: input.scope,
    complete: input.complete,
    otherCiEvidencePresent: input.otherCiEvidencePresent || input.reports.length > 0,
    projects: input.projects,
    findings: input.findings,
    links: input.diagnosticLinks,
  });
  const tests = evaluateFrontendCi({
    scope: input.scope,
    complete: input.complete,
    otherCiEvidencePresent:
      input.otherCiEvidencePresent ||
      input.projects.some(
        (project) => project.status === 'succeeded' || project.status === 'partial',
      ),
    reports: input.reports,
    findings: input.findings,
    matches: input.testMatches,
  });
  const rank: Record<Level, number> = {
    model_inferred: 0,
    static_tool: 1,
    test_reproduced: 2,
    runtime_verified: 3,
  };
  const compilerById = new Map(compiler.findings.map((finding) => [finding.id, finding]));
  const testById = new Map(tests.findings.map((finding) => [finding.id, finding]));
  const findings = input.findings.map((original) => {
    const compilerLevel = compilerById.get(original.id)?.evidenceLevel ?? original.evidenceLevel;
    const testLevel = testById.get(original.id)?.evidenceLevel ?? original.evidenceLevel;
    return {
      ...original,
      evidenceLevel: rank[compilerLevel] >= rank[testLevel] ? compilerLevel : testLevel,
    };
  });
  const availability = {
    typescript: input.projects.length > 0 ? compiler.card : 'TypeScript diagnostics unavailable.',
    tests: input.reports.length > 0 ? tests.card : 'Jest/Vitest reports unavailable.',
  };
  const text =
    input.projects.length === 0 && input.reports.length === 0 && !input.otherCiEvidencePresent
      ? 'No CI evidence available.'
      : `TypeScript: ${availability.typescript} Tests: ${availability.tests}`;
  return { findings, card: text, summary: text, availability };
}
