# ShipReady check coverage revalidation

`assessRequiredChecksWithCheckCoverageRevalidation` is an internal opt-in composition for an already authorized pull request binding. It reads the binding and complete base-branch rules before checks, then re-reads both binding and rules after the check inventory settles. The rule comparison uses requirement identity as a multiset, so list order is ignored and duplicate counts remain significant.

The check reader returns an explicit source: `{ complete: true, value }` when it can guarantee the inventory covers the requested head, or `{ complete: false }` when coverage is partial or otherwise unproven. Partial pages remain `unknown` even when their visible runs appear to pass, fail, or contain no matching run; they cannot assert a missing blocker. Complete inventories retain existing pass, fail, pending, and missing classifications. Existing callers using `assessRequiredChecksWithRuleRevalidation` keep its complete-only reader contract.

Callers must mark an inventory complete only when their collection process guarantees complete coverage for that exact head. A partial marker must be used if pagination, truncation, or another collection gap prevents that guarantee. The composition does not establish source authorization or fetch GitHub data itself; the caller owns authorization and reader trust.

Revalidation narrows the window for rules or head changes during collection but is not an atomic GitHub snapshot. A change immediately after the final observation remains possible. Tests use synthetic readers only and do not prove live API behavior or authorization.
