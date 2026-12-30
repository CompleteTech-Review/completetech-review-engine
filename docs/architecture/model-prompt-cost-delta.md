# ModelGuard offline prompt cost delta

`compareModelPromptCosts` in `packages/evidence/src/model-prompt-cost-delta.ts` is an internal offline module that attaches a token cost comparison to ModelGuard's prompt revision review by reusing `estimateTokenCosts`. It operates only on caller-supplied token counts and revision-specific rates; it performs no tokenization, provider calls, currency conversion, billing or sandbox execution.

Each prompt revision pair must provide a unique `promptId` bound to the exact `model` and `pricingRevision` used for the comparison. Duplicate `promptId` values throw `invalid normalized input`. Distinct prompts that share the same `model` and `pricingRevision` are evaluated separately through individual calls to `estimateTokenCosts` and are never aggregated across prompts, models or currencies.

Outputs preserve exact unsigned decimal integer strings for `inputTokens`, `outputTokens`, `minorNumerator` and `denominator`, along with the caller-supplied three-letter `currency` code. Added and reduced directions are reported independently (`growth`, `reduction`, `mixed` or `no-change`) so an input increase does not cancel an output reduction. A missing price or mismatched pricing revision with a nonzero token change yields a `missing-price` diagnostic with no invented amount; a zero change with no matching price produces neither an estimate nor a diagnostic.

Prompt bodies, variable values and any unknown extra fields are ignored and never copied into output, and supplied input objects are not mutated. The report records `estimatorEvidenceLevel: 'static_tool'` to reflect the underlying `estimateTokenCosts` output while capping ModelGuard's `evidenceLevel` at `model_inferred`. No verdict or merge decision is emitted.

This module is internal (not re-exported from `packages/evidence/src/index.ts`). Sandbox execution, live CI ingestion, runtime wiring and production acceptance remain unchanged and open for the relevant owners.
