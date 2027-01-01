import {
  assessArchUnitModuleEvidence,
  type ArchUnitModuleAssessment,
  type AttributedArchUnitReport,
} from './archunit-module-attribution.js';
import type { AnnotationScope } from './check-annotation-ingestion.js';
import type { TestStatus } from './junit.js';
import { NormalizationError } from './sarif.js';

const MAX_EXPECTED_RULES = 2_000;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_RULE_FIELD_LENGTH = 1024;

export interface ArchUnitRuleInventoryEntry {
  /** Trusted module identifier supplied by the caller, never read from report XML. */
  readonly module: string;
  /** Exact ArchUnit test class name expected to execute in that module. */
  readonly classname: string;
  /** Exact ArchUnit test method/rule name expected to execute in that module. */
  readonly name: string;
}

export interface ArchUnitRuleInventorySnapshot {
  /** Authorized scope supplied by the caller, never by the report. */
  readonly scope: AnnotationScope;
  /** True only for a complete, consistent view of the relevant CI sources. */
  readonly complete: boolean;
  /** Independently authorized expected `(module, classname, name)` executions. */
  readonly expectedRules: readonly ArchUnitRuleInventoryEntry[];
  /** All authorized, normalized attributed ArchUnit reports for the head. */
  readonly reports: readonly AttributedArchUnitReport[];
  /** Independent expected module on the finding, supplied by the caller. */
  readonly expectedModule: string;
  /** Caller-verified association between the finding and this exact test identity. */
  readonly rule: { readonly classname: string; readonly name: string };
}

export interface ArchUnitRuleObservation {
  readonly module: string;
  readonly classname: string;
  readonly name: string;
  readonly status: 'passed' | 'failed' | 'error';
  readonly artifactId: string;
}

export interface ArchUnitSkippedRule {
  readonly module: string;
  readonly classname: string;
  readonly name: string;
  readonly status: 'skipped';
  readonly artifactId: string;
}

export interface ArchUnitMissingRule {
  readonly module: string;
  readonly classname: string;
  readonly name: string;
}

export interface ArchUnitAmbiguousRule {
  readonly module: string;
  readonly classname: string;
  readonly name: string;
  readonly matchCount: number;
  readonly artifactIds: readonly string[];
  readonly statuses: readonly TestStatus[];
}

export interface ArchUnitRuleInventoryResult {
  readonly assessment: ArchUnitModuleAssessment;
  readonly inventoryState: 'evaluated' | 'empty' | 'unknown';
  readonly inventoryMessage: string;
  readonly observed: readonly ArchUnitRuleObservation[];
  readonly skipped: readonly ArchUnitSkippedRule[];
  readonly missing: readonly ArchUnitMissingRule[];
  readonly ambiguous: readonly ArchUnitAmbiguousRule[];
}

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validIdentifier(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

function validRuleField(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_RULE_FIELD_LENGTH
  );
}

function ruleKey(module: string, classname: string, name: string): string {
  return JSON.stringify([module, classname, name]);
}

function validateExpectedRules(rules: unknown): readonly ArchUnitRuleInventoryEntry[] {
  if (!Array.isArray(rules)) {
    throw new NormalizationError('invalid_input');
  }
  if (rules.length > MAX_EXPECTED_RULES) {
    throw new NormalizationError('size_limit');
  }

  const seen = new Set<string>();
  for (const entry of rules) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !validIdentifier(entry.module, MAX_IDENTIFIER_LENGTH) ||
      !validRuleField(entry.classname) ||
      !validRuleField(entry.name)
    ) {
      throw new NormalizationError('invalid_input');
    }
    const key = ruleKey(entry.module, entry.classname, entry.name);
    if (seen.has(key)) {
      throw new NormalizationError('invalid_input');
    }
    seen.add(key);
  }
  return rules as readonly ArchUnitRuleInventoryEntry[];
}

/**
 * Compare an independently authorized ArchUnit rule inventory against already
 * normalized, attributed JUnit reports while reusing module attribution for
 * the supplied finding.
 *
 * Rules are classified strictly within their declared `(module, classname, name)`
 * triple so a matching rule in another module cannot satisfy an expected
 * execution. Raw report messages and XML are never exposed, and Java is never
 * compiled or executed.
 */
export function assessArchUnitRuleInventory(
  input: ArchUnitRuleInventorySnapshot,
): ArchUnitRuleInventoryResult {
  if (!input || typeof input !== 'object') {
    throw new NormalizationError('invalid_input');
  }

  const expectedRules = validateExpectedRules(input.expectedRules);

  // Delegate scope, provenance, duplicate artifact, test-case cap, and finding
  // promotion checks to module attribution so promotion stays bound to
  // existing verified failure rules.
  const assessment = assessArchUnitModuleEvidence({
    scope: input.scope,
    complete: input.complete,
    reports: input.reports,
    expectedModule: input.expectedModule,
    rule: input.rule,
  });

  if (!input.complete) {
    return {
      assessment,
      inventoryState: 'unknown',
      inventoryMessage:
        'CI evidence availability is unknown; ArchUnit rule coverage cannot be determined.',
      observed: [],
      skipped: [],
      missing: [],
      ambiguous: [],
    };
  }

  if (expectedRules.length === 0) {
    return {
      assessment,
      inventoryState: 'empty',
      inventoryMessage: 'No ArchUnit rules are listed in the authorized inventory.',
      observed: [],
      skipped: [],
      missing: [],
      ambiguous: [],
    };
  }

  const matchesByKey = new Map<string, { status: TestStatus; artifactId: string }[]>();
  for (const entry of expectedRules) {
    matchesByKey.set(ruleKey(entry.module, entry.classname, entry.name), []);
  }

  for (const report of input.reports) {
    const moduleName = report.attribution.module;
    const artifactId = report.attribution.artifactId;
    for (const test of report.evidence.testCases) {
      if (test.classname === null) continue;
      const bucket = matchesByKey.get(ruleKey(moduleName, test.classname, test.name));
      if (bucket) {
        bucket.push({ status: test.status, artifactId });
      }
    }
  }

  const observed: ArchUnitRuleObservation[] = [];
  const skipped: ArchUnitSkippedRule[] = [];
  const missing: ArchUnitMissingRule[] = [];
  const ambiguous: ArchUnitAmbiguousRule[] = [];

  for (const entry of expectedRules) {
    const matches = matchesByKey.get(ruleKey(entry.module, entry.classname, entry.name))!;
    if (matches.length === 0) {
      missing.push({
        module: entry.module,
        classname: entry.classname,
        name: entry.name,
      });
    } else if (matches.length > 1) {
      const artifactIds = [...new Set(matches.map((match) => match.artifactId))].sort();
      const statuses = [...new Set(matches.map((match) => match.status))].sort();
      ambiguous.push({
        module: entry.module,
        classname: entry.classname,
        name: entry.name,
        matchCount: matches.length,
        artifactIds,
        statuses,
      });
    } else {
      const single = matches[0]!;
      if (single.status === 'skipped') {
        skipped.push({
          module: entry.module,
          classname: entry.classname,
          name: entry.name,
          status: 'skipped',
          artifactId: single.artifactId,
        });
      } else {
        observed.push({
          module: entry.module,
          classname: entry.classname,
          name: entry.name,
          status: single.status,
          artifactId: single.artifactId,
        });
      }
    }
  }

  return {
    assessment,
    inventoryState: 'evaluated',
    inventoryMessage: `Evaluated ${expectedRules.length} expected ArchUnit rule(s): ${observed.length} observed, ${skipped.length} skipped, ${missing.length} missing, ${ambiguous.length} ambiguous.`,
    observed,
    skipped,
    missing,
    ambiguous,
  };
}
